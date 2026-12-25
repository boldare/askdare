/** Checks the spike's own code on the fake: `pnpm selftest`. No key, no cost. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import {
  buildRequest,
  type ModelCall,
  newId,
  type StoredItem,
  textItem,
  type WireMessage,
} from './adapter.ts';
import { botTools, instructions, runTurn } from './bot.ts';
import { type Ctx, EXPERIMENTS, jsonbOrder } from './experiments.ts';
import { type Fake, type FakeOptions, startFake } from './fake.ts';
import { type Alias, BudgetError, costOf, createGuard, MODELS, worstCaseUsd } from './guard.ts';

const KEY = 'sk-ant-not-a-real-key';
const folder = (): string => mkdtempSync(join(tmpdir(), 's15-test-'));
let fake: Fake;
before(async () => {
  fake = await startFake();
});
after(() => fake.close());

function setup(alias: Alias, url: string, capUsd?: number, send?: typeof fetch): Ctx {
  const out = folder();
  const guard = createGuard({ file: join(out, 'ledger.json'), baseURL: url, ...(capUsd === undefined ? {} : { capUsd }), ...(send ? { fetch: send } : {}) });
  const client = new Anthropic({ apiKey: KEY, authToken: null, baseURL: url, logLevel: 'off', maxRetries: 0, fetch: guard.fetch });
  return { client, guard, alias, model: MODELS[alias], out, log: () => undefined };
}
const hello = (model: string, maxTokens = 100) => ({
  model,
  max_tokens: maxTokens,
  messages: [{ role: 'user' as const, content: 'Hi' }],
});

// ------------------------------------------------- the guard

test('a request that could pass the cap is never sent', async () => {
  const ctx = setup('opus', fake.url, 0.001);
  const sent = fake.requests.length;
  await assert.rejects(ctx.client.messages.stream(hello(ctx.model, 1000)).finalMessage(), (error: Error) => {
    return error instanceof BudgetError || error.cause instanceof BudgetError;
  });
  assert.equal(fake.requests.length, sent);
  assert.equal(await ctx.guard.spentUsd(), 0);
});

test('parallel requests share one cap', async () => {
  const ctx = setup('opus', fake.url, 0.003);
  const results = await Promise.allSettled([1, 2, 3].map(() => ctx.client.messages.stream(hello(ctx.model)).finalMessage()));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('a finished request is settled at its list price', async () => {
  const ctx = setup('opus', fake.url);
  const { usage } = await ctx.client.messages.stream(hello(ctx.model)).finalMessage();
  const expected = (usage.input_tokens * 4 + usage.output_tokens * 20) / 1e6;
  assert.ok(Math.abs((await ctx.guard.spentUsd()) - expected) < 1e-9);
  const ledger = JSON.parse(readFileSync(join(ctx.out, 'ledger.json'), 'utf8')) as { reserved: object };
  assert.deepEqual(ledger.reserved, {});
});

test('the cap holds across runs, and a stream that breaks off keeps its reservation', async () => {
  const broken = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":1}}}\n\n';
  assert.equal(costOf(broken, MODELS.opus), undefined);
  const ctx = setup('opus', fake.url, undefined, () =>
    Promise.resolve(new Response(broken, { headers: { 'content-type': 'text/event-stream' } })),
  );
  await assert.rejects(ctx.client.messages.stream(hello(ctx.model)).finalMessage());
  const kept = await ctx.guard.spentUsd();
  assert.equal(kept, worstCaseUsd(JSON.stringify({ ...hello(ctx.model), stream: true })));
  const again = createGuard({ file: join(ctx.out, 'ledger.json'), baseURL: fake.url });
  assert.equal(await again.spentUsd(), kept);
});

test('long Haiku prompts, cached tokens and other addresses are priced or refused', async () => {
  const usage = (input: number, read: number) =>
    JSON.stringify({ usage: { input_tokens: input, cache_read_input_tokens: read, output_tokens: 1000 } });
  assert.equal(costOf(usage(1000, 0), MODELS.haiku)?.toFixed(6), '0.000600');
  assert.equal(costOf(usage(1000, 100_000), MODELS.haiku)?.toFixed(6), '0.008000');
  assert.equal(costOf(usage(0, 1_000_000), MODELS.opus)?.toFixed(6), '0.220000');
  assert.throws(() => worstCaseUsd(JSON.stringify(hello('claude-unknown'))), BudgetError);
  const { guard } = setup('haiku', fake.url);
  await assert.rejects(guard.fetch('https://example.com/v1/messages', { method: 'POST', body: '{}' }), BudgetError);
  await assert.rejects(guard.fetch(`${fake.url}/v1/files`, { method: 'POST', body: '{}' }), BudgetError);
});

// ------------------------------------------------- the adapter

const call = (items: StoredItem[], more: Partial<ModelCall> = {}): ModelCall => ({
  model: MODELS.opus,
  effort: 'low',
  instructions: 'Be brief.',
  items,
  files: new Map(),
  tools: [],
  toolChoice: 'auto',
  maxOutputTokens: 100,
  endUser: 'user',
  ...more,
});
const shape = (messages: WireMessage[]): string[] =>
  messages.map((m) => `${m.role}: ${m.content.map((b) => String(b['text'] ?? b.type)).join(' | ')}`);

test('notes go after the last of the visitor’s messages, in stored order', () => {
  const { body } = buildRequest(
    call([
      textItem('user', 'one'),
      textItem('assistant', 'answer'),
      textItem('developer', 'note 1'),
      textItem('user', 'two'),
      textItem('developer', 'note 2'),
      textItem('user', 'three'),
      textItem('developer', 'note 3, for the next message'),
    ]),
  );
  assert.deepEqual(shape(body.messages), ['user: one', 'assistant: answer', 'user: two | three', 'system: note 1 | note 2']);
});

test('a declined turn leaves the request, and a note replaces it', () => {
  const declined = textItem('user', 'declined words');
  const { body } = buildRequest(
    call([
      textItem('user', 'one'),
      textItem('assistant', 'answer'),
      declined,
      { id: newId(), type: 'declined', from: declined.id, acted: false },
      textItem('user', 'two'),
    ]),
  );
  assert.ok(!JSON.stringify(body).includes('declined words'));
  assert.deepEqual(shape(body.messages).slice(0, 3), ['user: one', 'assistant: answer', 'user: two']);
  assert.match(shape(body.messages)[3]!, /^system: An earlier message/);
});

test('a last step’s note reaches only that request, in both places', async () => {
  for (const notePlace of ['system', 'user-text'] as const) {
    const ctx = setup('haiku', fake.url);
    const env = { instructions: instructions('off', 'off'), tools: botTools('off', 'off'), files: new Map() };
    const items: StoredItem[] = [];
    const turn = (text: string, lastStep?: 'after-tools') =>
      runTurn({ client: ctx.client, model: ctx.model, effort: 'high', items, text, env, options: { binding: 'error', retry: false, notePlace }, ...(lastStep ? { lastStep } : {}) });
    const first = await turn('What time is it in Warsaw?', 'after-tools');
    assert.equal(first.steps.length, 2);
    assert.ok(JSON.stringify(fake.requests.at(-1)!['body'].messages.at(-1)).includes('last step of the turn'));
    await turn('Good. Now tell me a story.');
    assert.ok(!JSON.stringify(fake.requests.at(-1)!['body'].messages).includes('last step of the turn'));
  }
});

test('an answer cut off in a call stores no call and stays replayable', async () => {
  const ctx = setup('opus', fake.url);
  const env = { instructions: instructions('off', 'off'), tools: botTools('off', 'off'), files: new Map() };
  const items: StoredItem[] = [];
  const turn = (text: string, maxTokens: number) =>
    runTurn({ client: ctx.client, model: ctx.model, effort: 'high', items, text, env, maxTokens, options: { binding: 'error', retry: false } });
  // 700 tokens of thinking fit, the call after it doesn't.
  assert.equal((await turn('What time is it in Warsaw?', 705)).stop, 'max_tokens');
  assert.equal(items.filter((i) => i.type === 'call').length, 0);
  assert.equal((await turn('Then tell me a story.', 4000)).stop, 'end_turn');
});

test('jsonb order changes the keys and nothing else', () => {
  const item = { type: 'tool_use', id: 'x', input: { timeZone: 'a', b: [{ zz: 1, a: 2 }] } };
  assert.equal(JSON.stringify(jsonbOrder(item)), '{"id":"x","type":"tool_use","input":{"b":[{"a":2,"zz":1}],"timeZone":"a"}}');
  assert.deepEqual(jsonbOrder(item), item);
});

// ------------------------------------------------- the prefix experiment

interface PrefixResult {
  checkRuns: boolean;
  countTokensRunsTheCheck: boolean;
  passed: number;
  failed: string[];
  inconclusive: string[];
  retried: boolean;
  open: { scenario: string; passed: boolean }[];
}
async function prefixOn(alias: Alias, options: FakeOptions = {}): Promise<PrefixResult> {
  const own = await startFake(options);
  try {
    return (await EXPERIMENTS.prefix(setup(alias, own.url))) as PrefixResult;
  } finally {
    await own.close();
  }
}

for (const alias of ['haiku', 'sonnet', 'opus'] as const) {
  test(`decision 3's rules pass the check on ${alias}`, async () => {
    const result = await prefixOn(alias);
    assert.equal(result.checkRuns, true);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.inconclusive, []);
    assert.equal(result.retried, true);
    assert.ok(result.passed >= 18);
  });
}

test('without a check the experiment says that it proves nothing', async () => {
  assert.equal((await prefixOn('opus', { noCheck: true })).checkRuns, false);
});

test('when token counting doesn’t run the check, real requests do', async () => {
  const result = await prefixOn('sonnet', { countWithoutCheck: true });
  assert.equal(result.countTokensRunsTheCheck, false);
  assert.deepEqual(result.failed, []);
});

// ------------------------------------------------- everything

test('the command runs every experiment on every model and keeps the key out of its files', async () => {
  const child = spawn(process.execPath, ['s15.ts', '--fake'], { cwd: import.meta.dirname, env: { ...process.env, ANTHROPIC_API_KEY: KEY } });
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (output += String(chunk)));
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(code, 0, output);
  assert.ok(!output.includes('FAIL'), output);
  const file = /Results: (.+)$/m.exec(output)![1]!;
  const text = readFileSync(file, 'utf8');
  const results = JSON.parse(text) as Record<string, Record<string, { result: { error?: unknown } }>>;
  assert.deepEqual(Object.keys(results).sort(), Object.keys(EXPERIMENTS).sort());
  for (const models of Object.values(results)) {
    assert.deepEqual(Object.keys(models), Object.keys(MODELS));
    for (const { result } of Object.values(models)) assert.equal(result.error, undefined);
  }
  assert.ok(!text.includes(KEY) && !output.includes(KEY));
  assert.ok(!existsSync(join(import.meta.dirname, 'ledger.json')) || !file.startsWith(import.meta.dirname));
});
