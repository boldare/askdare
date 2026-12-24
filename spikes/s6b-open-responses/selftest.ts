/**
 * What can be checked without a key: `pnpm test`. The guard against a fake fetch, and s6b.ts as a
 * child process against a local mock. Mock answers go to a temporary folder and are never results.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { CAPS_USD, costOf, createGuard, worstCaseUsd } from './guard.ts';
import type { Price } from './turn.ts';

const PRICE: Price = {
  input: 1,
  cached: 0.1,
  write: 1.25,
  output: 10,
  long: { above: 100_000, input: 5, cached: 0.5, write: 6, output: 20 },
};
const prices = { m: PRICE };
const tmp = (): string => mkdtempSync(join(tmpdir(), 's6b-'));
const post = (body: object): RequestInit => ({ method: 'POST', body: JSON.stringify({ model: 'm', max_output_tokens: 1000, ...body }) });
const USAGE = { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 500 } };

test('the caps stay under 6 USD together', () => {
  assert.ok(Object.values(CAPS_USD).reduce((a, b) => a + b, 0) < 6);
});

test('worst case: dearest input price, full output, the long tier, an unknown model', () => {
  const small = JSON.stringify({ model: 'm', max_output_tokens: 1000 });
  assert.ok(Math.abs(worstCaseUsd(small, prices) - ((small.length / 2.5) * 1.25 + 10_000) / 1e6) < 1e-9);
  const big = JSON.stringify({ model: 'm', max_output_tokens: 0, input: 'x'.repeat(500_000) });
  assert.ok(worstCaseUsd(big, prices) > 1.2);
  assert.equal(worstCaseUsd(small.replace('"m"', '"?"'), prices), worstCaseUsd(small.replace('"m"', '"m"'), prices));
});

test('cost: OpenRouter, helping.io, list price, and a stream', () => {
  assert.equal(costOf(JSON.stringify({ usage: { ...USAGE, cost: 0.5 } }), PRICE), 0.5);
  assert.equal(costOf(JSON.stringify({ usage: USAGE, 'helpingio:cost': { credits: '0.25' } }), PRICE), 0.25);
  const list = (500 * 1 + 500 * 0.1 + 100 * 10) / 1e6;
  assert.equal(costOf(JSON.stringify({ usage: USAGE }), PRICE), list);
  const sse = `data: {"type":"response.created","response":{"usage":null}}\n\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage: USAGE } })}\n\ndata: [DONE]\n\n`;
  assert.equal(costOf(sse, PRICE), list);
  assert.equal(costOf('{"usage":null}', PRICE), undefined);
});

test('a request that could pass the cap is never sent, and the ledger survives a restart', async () => {
  let sent = 0;
  const options = {
    provider: 'x',
    file: join(tmp(), 'spend.json'),
    prices,
    capUsd: 0.025,
    fetch: (async () => {
      sent += 1;
      return Response.json({ usage: { ...USAGE, cost: 0.009 } });
    }) as typeof fetch,
  };
  const first = createGuard(options);
  await first.fetch('http://x', post({}));
  await first.fetch('http://x', post({ n: 2 })).catch(() => {});
  assert.ok((await first.spentUsd()) <= 0.025);
  const before = sent;
  const second = createGuard(options);
  await second.fetch('http://x', post({})).catch(() => {});
  await second.spentUsd();
  await assert.rejects(second.fetch('http://x', post({})), /Budget: .* Nothing was sent/);
  assert.ok(second.refused());
  assert.ok(sent <= before + 1);
});

test('parallel requests cannot both fit', async () => {
  let sent = 0;
  const guard = createGuard({
    provider: 'x',
    file: join(tmp(), 'spend.json'),
    prices,
    capUsd: 0.015,
    fetch: (async () => {
      sent += 1;
      return Response.json({ usage: { ...USAGE, cost: 0.001 } });
    }) as typeof fetch,
  });
  const settled = await Promise.allSettled([guard.fetch('http://x', post({})), guard.fetch('http://x', post({}))]);
  assert.deepEqual(settled.map((s) => s.status), ['fulfilled', 'rejected']);
  assert.equal(sent, 1);
});

test('an HTTP error costs nothing; no usage, or no answer, keeps the reservation', async () => {
  const run = async (answer: () => Promise<Response>): Promise<number> => {
    const guard = createGuard({ provider: 'x', file: join(tmp(), 's.json'), prices, capUsd: 1, fetch: answer as typeof fetch });
    await guard.fetch('http://x', post({})).catch(() => {});
    return guard.spentUsd();
  };
  assert.equal(await run(async () => Response.json({ error: {} }, { status: 402 })), 0);
  assert.ok((await run(async () => Response.json({ status: 'failed' }))) > 0.01);
  assert.ok((await run(async () => Promise.reject(new Error('timeout')))) > 0.01);
});

// ---------------------------------------------------------------- s6b.ts against a mock

interface Body {
  model: string;
  stream?: boolean;
  input: string | { type?: string; role?: string }[];
  tools?: { name: string }[];
  tool_choice?: unknown;
  text?: { format?: { schema: { required: string[] } } };
}
const requests: { headers: Record<string, unknown>; body: Body }[] = [];

function answer(body: Body, bytes: number): Record<string, unknown> {
  const last = typeof body.input === 'string' ? undefined : body.input.at(-1);
  const calls = body.tools && body.tool_choice !== 'none' && last?.role === 'user';
  const text = body.text?.format
    ? JSON.stringify(Object.fromEntries(body.text.format.schema.required.map((id) => [id, { id, reasoning: 'r', pass: true }])))
    : body.tool_choice === 'none'
      ? '[Tool call: get_current_time {"timeZone":"Europe/Warsaw"}]'
      : 'OK.';
  return {
    id: 'gen-mock',
    object: 'response',
    model: body.model,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'secret-reasoning' },
      calls
        ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_current_time', arguments: '{"timeZone":"Europe/Warsaw"}' }
        : { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] },
    ],
    usage: {
      input_tokens: Math.round(bytes / 3.5),
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 400,
      output_tokens_details: { reasoning_tokens: 200 },
      total_tokens: 0,
    },
  };
}

const server = createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (c: Buffer) => parts.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(parts);
    const body = JSON.parse(raw.toString()) as Body;
    requests.push({ headers: req.headers, body: raw.length > 1e6 ? { ...body, input: [] } : body });
    const fail = (status: number, message: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: status, message }, error_type: 'mock' }));
    };
    if (req.headers.authorization?.includes('invalid-key')) return fail(401, 'bad key');
    if (body.model.includes('no-such-model')) return fail(400, 'not a valid model ID');
    if (raw.length > 3e6) return fail(400, 'maximum context length');
    const response = answer(body, raw.length);
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(response));
    }
    const item = (response['output'] as { type: string; content?: { text: string }[] }[])[1]!;
    const events: Record<string, unknown>[] = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [], usage: null } },
      { type: 'response.output_item.added', output_index: 1, item },
      ...(item.content ? [{ type: 'response.output_text.delta', delta: item.content[0]!.text }] : []),
      { type: 'response.output_item.done', output_index: 1, item },
      { type: 'response.completed', response },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(events.map((e, i) => `event: ${String(e['type'])}\ndata: ${JSON.stringify({ ...e, sequence_number: i })}\n\n`).join(''));
  });
});
let url = '';
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
after(() => server.close());

function probe(args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['s6b.ts', ...args], {
      cwd: import.meta.dirname,
      // Nothing of the caller's environment but PATH, so a real key can't get in.
      env: { PATH: process.env['PATH'], ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    child.stderr.on('data', (d) => (out += String(d)));
    child.on('close', (code) => done({ code, out }));
  });
}

for (const [provider, keyName, endpoints] of [
  ['openrouter', 'OPENROUTER_API_KEY', 'or-haiku,or-sonnet,or-glm-low'],
  ['helpingio', 'HELPINGIO_API_KEY', 'helpingio-haiku'],
] as const) {
  test(`every experiment runs against the mock: ${provider}`, async (t) => {
    requests.length = 0;
    const dir = tmp();
    const run = await probe([endpoints], { [keyName]: 'mock-key', PROBE_MOCK_URL: url, PROBE_OUT_DIR: dir });
    assert.equal(run.code, 0, run.out);
    const file = readFileSync(join(dir, `results-${provider}.json`), 'utf8');
    const results = JSON.parse(file) as Record<string, Record<string, { result: Record<string, never> }>>;
    for (const endpoint of endpoints.split(',')) {
      for (const [name, { result }] of Object.entries(results[endpoint]!)) assert.ok(!('failed' in result), `${endpoint} ${name}: ${JSON.stringify(result)}`);
      assert.equal(results[endpoint]!['conversation']!.result['turnsOk'], 20);
      assert.equal(results[endpoint]!['grader']!.result['passed'], 3);
      assert.equal((results[endpoint]!['finalStep']!.result['none-time-note'] as { callWrittenAsText: boolean }).callWrittenAsText, true);
    }
    assert.ok(!file.includes('mock-key') && !file.includes('secret-reasoning'));
    assert.ok(!readFileSync(join(dir, `fixtures/${provider}/${endpoints.split(',')[0]}-tools.json`), 'utf8').includes('secret-reasoning'));
    const turn = requests.find((r) => r.body.stream)! as unknown as { headers: Record<string, unknown>; body: Record<string, unknown> };
    if (provider === 'openrouter') {
      assert.deepEqual(turn.body['provider'], { zdr: true, data_collection: 'deny' });
      assert.deepEqual(turn.body['cache_control'], { type: 'ephemeral' });
    } else {
      assert.equal(turn.headers['helpingio-memory'], 'off');
      assert.equal(turn.body['provider'], undefined);
    }
    // No caching and 3.5 bytes a token: an estimate on the high side, not a measurement.
    t.diagnostic(run.out.trim().split('\n').at(-1)!);
  });
}

test('without a key nothing is sent, and --plan only prints', async () => {
  requests.length = 0;
  const dir = tmp();
  const env = { PROBE_MOCK_URL: url, PROBE_OUT_DIR: dir };
  const run = await probe(['or-haiku'], env);
  assert.equal(run.code, 1);
  assert.match(run.out, /OPENROUTER_API_KEY is not set/);
  assert.equal((await probe(['or-haiku,helpingio-haiku', '--plan'], { ...env, OPENROUTER_API_KEY: 'k' })).code, 0);
  assert.equal(requests.length, 0);
  assert.ok(!existsSync(join(dir, 'spend-openrouter.json')));
});
