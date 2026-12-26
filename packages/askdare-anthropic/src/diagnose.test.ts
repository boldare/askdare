import type { AdapterDiagnoseRequest, ModelAdapter } from '@boldare/askdare';
import { describe, expect, it, vi } from 'vitest';
import { anthropicAdapter } from './adapter';
import { type Answer, FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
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

describe('diagnose (ADR-0047, decision 4)', () => {
  it('checks the model, then counts a request with a system message', async () => {
    expect(await checks()).toEqual([
      { status: 'ok', title: `Anthropic has the model ${FAKE_MODEL} for this key.` },
      { status: 'ok', title: `Anthropic counts a request with a system message on ${FAKE_MODEL}.` },
    ]);
    const [model, count] = fake().requests;
    expect(model).toMatchObject({ method: 'GET', url: `${FAKE_BASE_URL}/v1/models/${FAKE_MODEL}` });
    expect(count?.url).toBe(`${FAKE_BASE_URL}/v1/messages/count_tokens`);
    expect(count?.body).toMatchObject({
      model: FAKE_MODEL,
      messages: [{ role: 'user' }, { role: 'system' }],
    });
    expect(count?.body).not.toHaveProperty('output_config');
  });

  it("counts with the bot's effort", async () => {
    await checks(testAdapter(), { settings: { reasoningEffort: 'high' } });
    expect(fake().requests[1]?.body).toMatchObject({ output_config: { effort: 'high' } });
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
      expect.objectContaining({
        status: 'fail',
        title: 'Anthropic refused the API key (HTTP 401).',
      }),
    ]);
    expect(fake().requests).toHaveLength(1);
  });

  it('fails once for a model Anthropic doesn’t have', async () => {
    fake().script('models', failing(404, 'not_found_error'));
    expect(await checks()).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: `Anthropic doesn't have the model ${FAKE_MODEL} (HTTP 404).`,
      }),
    ]);
  });

  it('names the kind and status of another failure, and still counts', async () => {
    fake().script('models', failing(500, 'api_error'));
    expect(await checks()).toEqual([
      { status: 'fail', title: 'Could not read the model (HTTP 500, temporary).' },
      expect.objectContaining({ status: 'ok' }),
    ]);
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
    const [model, count] = await checks();
    expect(model?.status).toBe('ok');
    expect(count).toEqual({
      status: 'fail',
      title: 'The Anthropic account has no credits left (HTTP 400).',
      fix: expect.stringMatching(/Add credits/),
    });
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
    const [, count] = await checks();
    expect(count).toMatchObject({
      status: 'fail',
      title: `Anthropic refused a request with a system message on ${FAKE_MODEL} (HTTP 400).`,
    });
    expect(JSON.stringify(count)).not.toContain('not supported');
  });

  it('names the kind and status when the count fails otherwise', async () => {
    fake().script('count_tokens', failing(529, 'overloaded_error'));
    const [, count] = await checks();
    expect(count).toEqual({
      status: 'fail',
      title: 'Could not count the tokens of a request (HTTP 529, temporary).',
    });
  });

  it('stops without a request when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await checks(testAdapter(), { signal: controller.signal })).toEqual([
      { status: 'fail', title: 'The checks of Anthropic stopped before they ended.' },
    ]);
    expect(fake().requests).toEqual([]);
  });
});
