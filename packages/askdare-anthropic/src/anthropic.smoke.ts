/**
 * Live check of the Claude adapter (ADR-0047, decision 9). Never part of `pnpm test`, and skipped
 * without a key:
 *
 *   ANTHROPIC_API_KEY=… pnpm smoke packages/askdare-anthropic
 *
 * `SMOKE_ANTHROPIC_MODEL` picks the model. The default is Sonnet 5.6, since Haiku's defaults hide a
 * broken prefix (S15). It drives the adapter itself, not core's chat route: the smoke job has no
 * build step, and its config aliases only `@boldare/askdare` and its `./testing` entry.
 *
 * A run makes about 12 short paid calls and 4 free ones. Estimated from list prices, not measured:
 * under 0.05 USD on Sonnet 5.6. It prints the usage of each call, never the key or the answers.
 */
import { APIError } from '@anthropic-ai/sdk';
import type { ModelAdapter, ModelCall, ModelEvent, StoredItem } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import { anthropicAdapter } from './adapter';
import { ANTHROPIC_BASE_URL } from './base-url';
import { classifyAnthropic } from './classify';
import { anthropicClient } from './client';
import { checkedOptions } from './options';
import { buildRequest } from './request';

const apiKey = process.env['ANTHROPIC_API_KEY'];
const model = process.env['SMOKE_ANTHROPIC_MODEL'] || 'claude-sonnet-5-6';

type Done = Extract<ModelEvent, { readonly type: 'done' }>;

const INSTRUCTIONS = 'You answer questions about cities for a travel site. Be brief.';
const LAST_STEP =
  'This is the last step of the turn: no tool can run now. Answer the visitor with what you have.';

const TOOLS: ModelCall['tools'] = [
  ['get_weather', 'The current weather in a city.'],
  ['get_time', 'The local time in a city.'],
].map(([name = '', description = '']) => ({
  name,
  description,
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'The city, in English.' } },
    required: ['city'],
    additionalProperties: false,
  },
}));

let counter = 0;
const visitor = (text: string): StoredItem => {
  counter += 1;
  return {
    id: `itm_smoke_${counter}`,
    type: 'message',
    role: 'user',
    parts: [{ type: 'text', text }],
  };
};

const call = (items: readonly StoredItem[], fields: Partial<ModelCall> = {}): ModelCall => ({
  model,
  settings: { reasoningEffort: 'low' },
  instructions: INSTRUCTIONS,
  note: undefined,
  items,
  files: new Map(),
  tools: TOOLS,
  toolChoice: 'auto',
  maxOutputTokens: undefined,
  endUser: 'a1'.repeat(32),
  signal: AbortSignal.timeout(60_000),
  ...fields,
});

/** One call's done, with its usage printed. Throws what the call threw. */
async function respond(adapter: ModelAdapter, request: ModelCall, label: string): Promise<Done> {
  let done: Done | undefined;
  for await (const event of adapter.respond(request)) if (event.type === 'done') done = event;
  if (done === undefined) throw new Error(`${label}: no done`);
  console.log(`${label}: stop ${done.stop}, usage ${JSON.stringify(done.usage)}`);
  return done;
}

/** The items core stores for an answer, with an output for each call. */
function stored(done: Done): StoredItem[] {
  const outputs = done.items.flatMap((item): StoredItem[] =>
    item.type === 'call'
      ? [
          {
            id: `${item.id}_output`,
            type: 'call_output',
            callId: item.callId,
            output:
              item.name === 'get_weather'
                ? '{"city":"Oslo","tempC":4,"sky":"snow"}'
                : '{"city":"Oslo","time":"14:05"}',
          },
        ]
      : [],
  );
  return [
    ...done.items.filter((item) => item.type !== 'native'),
    ...done.items.filter((item) => item.type === 'native'),
    ...outputs,
  ];
}

describe.skipIf(!apiKey)(`Claude (live, ${model})`, () => {
  const adapter = (): ModelAdapter =>
    anthropicAdapter(checkedOptions({ apiKey, baseURL: ANTHROPIC_BASE_URL }));

  it('passes the doctor checks', async () => {
    const checks = await adapter().diagnose({
      model,
      settings: { reasoningEffort: 'low' },
      maxOutputTokens: 1_024,
      signal: AbortSignal.timeout(20_000),
    });
    console.log(`doctor: ${checks.map((check) => check.status).join(', ')}`);
    expect(checks.map((check) => check.status)).toEqual(['ok', 'ok']);
  }, 30_000);

  it('answers two plain turns', async () => {
    const live = adapter();
    const items: StoredItem[] = [visitor('Name one city in Norway, in one word.')];
    items.push(...stored(await respond(live, call(items, { tools: [] }), 'plain 1')));
    items.push(visitor('And one in Sweden?'));
    const done = await respond(live, call(items, { tools: [] }), 'plain 2');
    expect(done.stop).toBe('end');
  }, 120_000);

  it('runs two tools, answers, and takes a follow-up', async () => {
    const live = adapter();
    const items: StoredItem[] = [
      visitor('What are the weather and the local time in Oslo? Use both tools at once.'),
    ];
    for (let step = 1; step <= 3; step += 1) {
      const done = await respond(live, call(items), `tools, step ${step}`);
      items.push(...stored(done));
      if (done.stop === 'end') break;
      expect(done.stop).toBe('tool_calls');
    }
    expect(items.filter((item) => item.type === 'call').length).toBeGreaterThan(0);
    items.push(visitor('Thanks. Should I take a coat?'));
    expect((await respond(live, call(items), 'follow-up')).stop).toBe('end');
  }, 180_000);

  it('answers in text on a forced last step', async () => {
    const live = adapter();
    const items: StoredItem[] = [visitor('What is the weather in Oslo, and the time there?')];
    items.push(...stored(await respond(live, call(items), 'last step, first call')));
    const done = await respond(
      live,
      call(items, { toolChoice: 'none', note: LAST_STEP, maxOutputTokens: 1_024 }),
      'last step',
    );
    expect(done.stop).toBe('end');
    expect(done.items.some((item) => item.type === 'message')).toBe(true);
  }, 120_000);

  it('takes instructions that changed between turns without a 400', async () => {
    const live = adapter();
    const items: StoredItem[] = [visitor('Which is larger, Oslo or Bergen?')];
    items.push(
      ...stored(
        await respond(live, call(items, { instructions: `${INSTRUCTIONS} Day 1.` }), 'changed 1'),
      ),
    );
    items.push(visitor('And by area?'));
    const done = await respond(
      live,
      call(items, { instructions: `${INSTRUCTIONS} Day 2.` }),
      'changed 2',
    );
    expect(done.stop).toBe('end');
  }, 120_000);

  it('meets a refusal of a token count with an edited earlier message: the prefix check is on', async () => {
    const live = adapter();
    const items: StoredItem[] = [
      visitor(
        'Three teams pay 1,215.40, 1,524.94 and 1,524.94 EUR a year. What do they pay together, and is the square in our logo blue?',
      ),
    ];
    const first = await respond(
      live,
      call(items, { tools: [], settings: { reasoningEffort: 'high' } }),
      'prefix, first turn',
    );
    items.push(...stored(first));
    items.push(visitor('Thanks. And per month?'));
    const { body } = buildRequest(
      call(items, { tools: [], settings: { reasoningEffort: 'high' } }),
    );
    const messages = structuredClone(body.messages);
    // Without thinking in the request, nothing is checked and the run proves nothing.
    expect(JSON.stringify(messages)).toContain('"thinking"');
    const [question] = messages;
    const [text] = Array.isArray(question?.content) ? question.content : [];
    if (text?.type === 'text') text.text = 'Three teams pay something. What do they pay together?';
    const counted = await anthropicClient(String(apiKey), ANTHROPIC_BASE_URL)
      .messages.countTokens(
        // The same `system` blocks as the turns: only the edited message may differ.
        { model, system: body.system ?? [], messages },
        { signal: AbortSignal.timeout(20_000) },
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(counted).toBeInstanceOf(APIError);
    expect((counted as APIError).status).toBe(400);
    expect((counted as APIError).apiMessage).toMatch(/bound to a different conversation/);
  }, 120_000);

  it('makes an unknown model configuration', async () => {
    let thrown: unknown;
    try {
      await respond(
        adapter(),
        call([visitor('Hello?')], { model: 'claude-no-such-model-0' }),
        'unknown model',
      );
    } catch (error) {
      thrown = error;
    }
    expect(classifyAnthropic(thrown)).toMatchObject({ kind: 'configuration' });
  }, 60_000);
});
