import type { AdapterDiagnoseRequest, ModelAdapter } from '@boldare/askdare';
import { describe, expect, it, vi } from 'vitest';
import { anthropicAdapter } from './adapter';
import { anthropicClient } from './client';
import { diagnoseAnthropic } from './diagnose';
import { type Answer, FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { useHostileEnvironment } from './hostile-environment';
import { checkedOptions } from './options';
import { KEY, testAdapter, useFakeAnthropic } from './test-kit';

/* ADR-0047, decision 4, the row "doctor": free checks of the key, the model and a system message. */

useHostileEnvironment();
const fake = useFakeAnthropic({ quoteKey: true });

const request = (fields: Partial<AdapterDiagnoseRequest> = {}): AdapterDiagnoseRequest => ({
  model: FAKE_MODEL,
  settings: {},
  maxOutputTokens: 1_024,
  signal: new AbortController().signal,
  ...fields,
});

async function checks(adapter: ModelAdapter = testAdapter(), fields = {}) {
  const found = await adapter.diagnose(request(fields));
  expect(found.length).toBeLessThanOrEqual(3);
  const shown = JSON.stringify(found);
  expect(shown).not.toContain(KEY);
  expect(shown).not.toContain('sent with');
  return found;
}

const failing = (status: number, type: string, message = 'Something failed.'): Answer => ({
  status,
  error: { type, message },
  headers: { 'x-should-retry': 'false' },
});

/** A failure the SDK would try again at once, as it does for a turn. */
const retried = (status: number): Answer => ({
  status,
  error: { type: 'api_error', message: 'Something failed.' },
  headers: { 'x-should-retry': 'true', 'retry-after-ms': '1' },
});

const MODEL_OK = { status: 'ok', title: `Anthropic has the model ${FAKE_MODEL} for this key.` };
const COUNT_OK = {
  status: 'ok',
  title: `Anthropic counts a request with a system message on ${FAKE_MODEL}.`,
};
const STOPPED = { status: 'fail', title: 'The checks of Anthropic stopped before they ended.' };

const endpoints = () => fake().requests.map((each) => each.endpoint);

describe('diagnose (ADR-0047, decision 4)', () => {
  it('checks the model, then counts a request with a system message', async () => {
    expect(await checks()).toEqual([MODEL_OK, COUNT_OK]);
    const [model, count] = fake().requests;
    expect([model?.method, model?.url]).toEqual([
      'GET',
      `${FAKE_BASE_URL}/v1/models/${FAKE_MODEL}`,
    ]);
    expect([count?.method, count?.url]).toEqual([
      'POST',
      `${FAKE_BASE_URL}/v1/messages/count_tokens`,
    ]);
    expect(count?.body).toEqual({
      model: FAKE_MODEL,
      system: 'You answer questions about this website. Be brief.',
      messages: [
        { role: 'user', content: 'Hello.' },
        {
          role: 'system',
          content: 'This app received the following while the visitor was writing.',
        },
      ],
    });
  });

  it("counts with the bot's effort", async () => {
    await checks(testAdapter(), { settings: { reasoningEffort: 'high' } });
    expect(fake().requests[1]?.body?.['output_config']).toEqual({ effort: 'high' });
  });

  it('fails once without a request when there is no key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const adapter = anthropicAdapter(checkedOptions({ baseURL: FAKE_BASE_URL }));
    expect(await checks(adapter)).toEqual([
      {
        status: 'fail',
        title: 'ANTHROPIC_API_KEY is not set.',
        fix: 'Set ANTHROPIC_API_KEY where the app runs, or pass apiKey to anthropic().',
      },
    ]);
    expect(fake().requests).toEqual([]);
  });

  it('fails once for a key Anthropic refuses', async () => {
    fake().script('models', failing(401, 'authentication_error'));
    expect(await checks()).toEqual([
      {
        status: 'fail',
        title: 'Anthropic refused the API key (HTTP 401).',
        fix: 'Check ANTHROPIC_API_KEY or the apiKey given to anthropic(), and that the key is active.',
      },
    ]);
    expect(endpoints()).toEqual(['models']);
  });

  it('fails once for a model Anthropic doesn’t have', async () => {
    fake().script('models', failing(404, 'not_found_error'));
    expect(await checks()).toEqual([
      {
        status: 'fail',
        title: `Anthropic doesn't have the model ${FAKE_MODEL} (HTTP 404).`,
        fix: 'Check the model in defineBot: it takes the ID of a Claude model.',
      },
    ]);
    expect(endpoints()).toEqual(['models']);
  });

  it('names the kind and status of another failure, and still counts', async () => {
    fake().script('models', failing(500, 'api_error'));
    expect(await checks()).toEqual([
      { status: 'fail', title: 'Could not read the model (HTTP 500, temporary).' },
      COUNT_OK,
    ]);
  });

  it('says when Anthropic could not be reached', async () => {
    fake().script('models', { network: true });
    expect(await checks()).toEqual([
      { status: 'fail', title: 'Could not reach Anthropic to read the model.' },
      COUNT_OK,
    ]);
  });

  it('gives the advice for a request its fetch refused, not a failed connection', async () => {
    const client = anthropicClient(KEY, FAKE_BASE_URL);
    client.baseURL = 'https://elsewhere.test';
    const fix =
      'anthropic() refused a request to another address than its baseURL. Check baseURL, and update @boldare/askdare-anthropic.';
    expect(await diagnoseAnthropic(() => client, request())).toEqual([
      { status: 'fail', title: 'Could not read the model (configuration).', fix },
      { status: 'fail', title: 'Could not count the tokens of a request (configuration).', fix },
    ]);
    expect(fake().requests).toEqual([]);
  });

  it('finds an account without credits, which the models endpoint misses', async () => {
    fake().script(
      'count_tokens',
      failing(
        400,
        'invalid_request_error',
        'Your credit balance is too low to access the Anthropic API.',
      ),
    );
    expect(await checks()).toEqual([
      MODEL_OK,
      {
        status: 'fail',
        title: 'The Anthropic account has no credits left (HTTP 400).',
        fix: 'The Anthropic account has no credits left. Add credits in the Claude Console.',
      },
    ]);
  });

  it('finds a model or setting that refuses the request', async () => {
    fake().script(
      'count_tokens',
      failing(
        400,
        'invalid_request_error',
        "messages.1: role 'system' is not supported on this model",
      ),
    );
    expect(await checks()).toEqual([
      MODEL_OK,
      {
        status: 'fail',
        title: `Anthropic refused a request with a system message on ${FAKE_MODEL} (HTTP 400).`,
        fix: "Anthropic refused the request (HTTP 400). Check the bot's model and model.reasoning.effort, and the account's spend limit and data retention in the Claude Console.",
      },
    ]);
  });

  it('names the kind and status when the count fails otherwise', async () => {
    fake().script('count_tokens', failing(529, 'overloaded_error'));
    expect(await checks()).toEqual([
      MODEL_OK,
      { status: 'fail', title: 'Could not count the tokens of a request (HTTP 529, temporary).' },
    ]);
  });

  it('makes each check once, where a turn would try again', async () => {
    fake().script('models', retried(500));
    fake().script('count_tokens', retried(500));
    expect(await checks()).toEqual([
      { status: 'fail', title: 'Could not read the model (HTTP 500, temporary).' },
      { status: 'fail', title: 'Could not count the tokens of a request (HTTP 500, temporary).' },
    ]);
    expect(endpoints()).toEqual(['models', 'count_tokens']);
  });

  it('stops without a request when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await checks(testAdapter(), { signal: controller.signal })).toEqual([STOPPED]);
    expect(fake().requests).toEqual([]);
  });

  it('aborts the model check under way with the signal', async () => {
    fake().script('models', { json: { type: 'model', id: FAKE_MODEL }, afterMs: 2_000 });
    const controller = new AbortController();
    const found = checks(testAdapter(), { signal: controller.signal });
    await vi.waitUntil(() => endpoints().includes('models'));
    controller.abort();
    expect(await found).toEqual([STOPPED]);
    expect(endpoints()).toEqual(['models']);
  });

  it('aborts the count under way with the signal', async () => {
    fake().script('count_tokens', { json: { input_tokens: 20 }, afterMs: 2_000 });
    const controller = new AbortController();
    const found = checks(testAdapter(), { signal: controller.signal });
    await vi.waitUntil(() => endpoints().includes('count_tokens'));
    controller.abort();
    expect(await found).toEqual([MODEL_OK, STOPPED]);
  });
});

describe('diagnose with refusalFallback (ADR-0047, decision 4)', () => {
  const withFallback = () => testAdapter({ models: { [FAKE_MODEL]: { refusalFallback: true } } });
  const model = (fields: Record<string, unknown>): Answer => ({
    json: { type: 'model', id: FAKE_MODEL, display_name: FAKE_MODEL, ...fields },
  });
  const FAIL = {
    status: 'fail',
    title: `Anthropic has no fallback after a refusal on ${FAKE_MODEL}.`,
    fix: 'Remove refusalFallback for this model in anthropic({ models }), or use a model that has one.',
  };
  const WARN = {
    status: 'warn',
    title: `Anthropic didn't say whether ${FAKE_MODEL} has a fallback after a refusal.`,
    fix: "Check the model in Anthropic's docs, or remove refusalFallback for it.",
  };

  it('reads the model with the beta, once, and says it has a fallback', async () => {
    expect(await checks(withFallback())).toEqual([
      MODEL_OK,
      {
        status: 'ok',
        title: `Anthropic can retry a refusal on ${FAKE_MODEL} on another model (beta).`,
      },
      COUNT_OK,
    ]);
    expect(endpoints()).toEqual(['models', 'count_tokens']);
    const [read, count] = fake().requests;
    expect(read?.headers['anthropic-beta']).toBe(SERVER_SIDE_FALLBACK_BETA);
    // The token count takes neither, so it stays as without the option.
    expect(count?.headers['anthropic-beta']).toBeUndefined();
    expect(count?.body).not.toHaveProperty('fallbacks');
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ['an empty list', { allowed_fallback_models: [] }, FAIL],
    ['null', { allowed_fallback_models: null }, WARN],
    ['nothing', {}, WARN],
    ['no list', { allowed_fallback_models: 'claude-x' }, WARN],
  ])('makes %s of fallback models a check of its own', async (_, fields, expected) => {
    fake().script('models', model(fields));
    expect(await checks(withFallback())).toEqual([MODEL_OK, expected, COUNT_OK]);
  });

  it('never names the models the endpoint lists', async () => {
    fake().script(
      'models',
      model({ allowed_fallback_models: ['claude-listed-1', 'claude-listed-2'] }),
    );
    const found = await checks(withFallback());
    expect(found.map((check) => check.status)).toEqual(['ok', 'ok', 'ok']);
    expect(JSON.stringify(found)).not.toContain('claude-listed');
  });

  it.each([
    [401, 'authentication_error'],
    [404, 'not_found_error'],
  ])('answers a %i as without the option, with no check of the fallback', async (status, type) => {
    fake().script('models', failing(status, type));
    const found = await checks(withFallback());
    fake().script('models', failing(status, type));
    expect(found).toEqual(await checks());
    expect(JSON.stringify(found)).not.toContain('fallback');
  });

  it('names another failure as without the option, and still counts', async () => {
    fake().script('models', failing(500, 'api_error'));
    expect(await checks(withFallback())).toEqual([
      { status: 'fail', title: 'Could not read the model (HTTP 500, temporary).' },
      COUNT_OK,
    ]);
  });

  it('sends the same requests as before without the option', async () => {
    await checks();
    for (const request of fake().requests) {
      expect(request.headers['anthropic-beta']).toBeUndefined();
      expect(request.body ?? {}).not.toHaveProperty('fallbacks');
    }
  });
});
