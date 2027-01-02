import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBot } from '../../askdare/src/bot/define-bot';
import { CHECK_DEADLINE_MS } from '../../askdare/src/checks/bounds';
import { runCheck } from '../../askdare/src/checks/run-check';
import {
  CHECK_SCHEMA,
  checkRequest,
  MARKER,
  runRequest,
  VERDICT,
} from '../../askdare/src/checks/testing/check-kit';
import { memoryConversations } from '../../askdare/src/conversations/memory';
import type { CheckRequest, ModelGateway } from '../../askdare/src/gateway';
import { checkBotOnAdapter } from '../../askdare/src/model/adapter-checks';
import { adapterGateway } from '../../askdare/src/model/adapter-gateway';
import { adapterOf, type CheckedAdapter } from '../../askdare/src/model/model-provider';
import { anthropic } from './anthropic';
import { answered, stoppedWith } from './built-events';
import { FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
import type { AnthropicOptions } from './options';
import { KEY, useFakeAnthropic } from './test-kit';

/*
 * A check call on Claude (ADR-0052, decision 4): the real adapter, as `anthropic()` builds it,
 * through core's adapter gateway, against the fake API. It sends the check's schema as
 * `output_config.format`, as it does the grader's.
 */

const fake = useFakeAnthropic();

afterEach(() => {
  vi.useRealTimers();
});

type Models = NonNullable<AnthropicOptions['models']>;

const MARKED: Models = { [FAKE_MODEL]: { structuredOutputs: true } };

function checkedOf(models: Models = MARKED): CheckedAdapter {
  const checked = adapterOf(anthropic({ apiKey: KEY, baseURL: FAKE_BASE_URL, models }));
  if (!checked) throw new Error('anthropic() is no adapter.');
  return checked;
}

const gatewayOf = (models?: Models): ModelGateway => adapterGateway(checkedOf(models));

const check = (overrides: Partial<CheckRequest> = {}) => {
  const gateway = gatewayOf();
  if (!gateway.check) throw new Error('The adapter gateway checks.');
  return gateway.check(checkRequest({ model: FAKE_MODEL, modelSettings: {}, ...overrides }));
};

const json = JSON.stringify(VERDICT);

describe('the request', () => {
  it('sends the schema as output_config.format, 1,000 tokens at most, no tools, and the pseudonym', async () => {
    fake().script('messages', { events: answered(json.slice(0, 12), json.slice(12)) });
    await check();
    const [body] = fake().messages();
    expect(fake().messages()).toHaveLength(1);
    expect(body).toMatchObject({
      model: FAKE_MODEL,
      max_tokens: 1000,
      system: expect.anything(),
      metadata: { user_id: 'pseudonym' },
      output_config: { format: { type: 'json_schema', schema: CHECK_SCHEMA } },
    });
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
    expect(JSON.stringify(body?.['messages'])).toContain(MARKER);
    expect(JSON.stringify(body?.['system'])).toContain('Check the answer.');
  });
});

describe('the outcomes', () => {
  it('reads the output as JSON, with the model and usage', async () => {
    fake().script('messages', { events: answered(json.slice(0, 12), json.slice(12)) });
    expect(await check()).toMatchObject({
      outcome: 'ok',
      output: VERDICT,
      model: FAKE_MODEL,
      usage: { inputTokens: 40, outputTokens: 42 },
    });
  });

  it.each([
    ['refusal', 'refused'],
    ['max_tokens', 'incomplete'],
    ['schema_enforcement_failed', 'malformed'],
  ])('reports a stop with %s as %s', async (stop, outcome) => {
    fake().script('messages', { events: stoppedWith(stop) });
    const result = await check();
    expect(result).toMatchObject({ outcome, model: FAKE_MODEL });
    expect(result).not.toHaveProperty('output');
  });

  it('reports text that is no JSON as malformed', async () => {
    fake().script('messages', { events: answered('It is ', 'fine.') });
    expect(await check()).toMatchObject({ outcome: 'malformed' });
  });
});

describe('through runCheck', () => {
  it('ends ok and settles the usage', async () => {
    fake().script('messages', { events: answered(json.slice(0, 12), json.slice(12)) });
    const request = runRequest(gatewayOf(), { model: FAKE_MODEL, modelSettings: {} });
    const run = await runCheck(request);
    expect(run).toMatchObject({ outcome: 'ok', verdict: VERDICT, called: true });
    expect(request.settled).toEqual([run.usage]);
  });

  it('ends failed (timeout) at the 5 s deadline, and not a millisecond before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fake().script('messages', { json: {}, afterMs: 60_000 });
    const request = runRequest(gatewayOf(), { model: FAKE_MODEL, modelSettings: {} });
    let done = false;
    const pending = runCheck(request).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'failed', reason: 'timeout', called: true });
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code, message }) => [code, message])).toEqual([
      ['timeout', 'The commitments check failed (TimeoutError).'],
    ]);
  });

  it('ends failed (error) with bot_unavailable for a model without structuredOutputs, with no call', async () => {
    const request = runRequest(gatewayOf({}), { model: FAKE_MODEL, modelSettings: {} });
    expect(await runCheck(request)).toMatchObject({ outcome: 'failed', reason: 'error' });
    expect(request.errors.map(({ code }) => code)).toEqual(['bot_unavailable']);
    expect(fake().messages()).toHaveLength(0);
  });
});

describe('at startup (checkBotOnAdapter)', () => {
  const bot = createBot({ id: 'support', model: FAKE_MODEL, instructions: 'Be brief.' });
  const setup = { conversations: memoryConversations(), files: false, eval: undefined };
  const SETTING = 'guardrails.commitments.model';
  const checks = [{ setting: SETTING, model: FAKE_MODEL, settings: {} }];

  it('refuses a check model without structuredOutputs: true, naming the setting', () => {
    expect(() => checkBotOnAdapter(bot, checkedOf({}), setup, checks)).toThrow(
      `[askdare] Bot "support" runs on Anthropic, but ${SETTING}'s model "${FAKE_MODEL}" isn't marked structuredOutputs: true in the provider's models. Pick a model with structured outputs, copy its entry from the docs, or remove ${SETTING}.`,
    );
  });

  it('accepts one marked structuredOutputs: true in models', () => {
    expect(() => checkBotOnAdapter(bot, checkedOf(MARKED), setup, checks)).not.toThrow();
  });
});
