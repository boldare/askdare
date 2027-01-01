import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ModelGateway, ServiceDiagnoseRequest } from '../gateway';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex, memoryKnowledgeStore } from '../knowledge/memory-index';
import type { KnowledgeIndex } from '../knowledge/port';
import { createOpenAIGateway } from './gateway';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

const server = setupServer();
let gateway: ModelGateway;
const calls: string[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    calls.push(`${request.method} ${new URL(request.url).pathname.replace('/v1', '')}`);
  });
  gateway = createOpenAIGateway({ apiKey: 'sk-test', baseURL: OPENAI_TEST_BASE_URL });
});
afterEach(() => {
  server.resetHandlers();
  calls.length = 0;
});
afterAll(() => server.close());

const url = (path: string) => `${OPENAI_TEST_BASE_URL}${path}`;
const error = (status: number, code: string, message = 'Incorrect API key provided: sk-ab***yz') =>
  HttpResponse.json({ error: { message, type: 'invalid_request_error', code } }, { status });

/** Every endpoint answering as for a healthy project. */
const healthy = [
  http.get(url('/models/:model'), ({ params }) =>
    HttpResponse.json({ id: params['model'], object: 'model', created: 0, owned_by: 'openai' }),
  ),
  http.post(url('/responses'), () =>
    HttpResponse.json({ id: 'resp_1', object: 'response', status: 'completed', output: [] }),
  ),
  http.get(url('/vector_stores/:id'), ({ params }) =>
    HttpResponse.json({
      id: params['id'],
      object: 'vector_store',
      status: 'completed',
      file_counts: { completed: 12, failed: 0, in_progress: 0, cancelled: 0, total: 12 },
    }),
  ),
  http.post(url('/audio/transcriptions'), () => HttpResponse.json({ text: '' })),
  http.post(url('/files'), () => HttpResponse.json({ id: 'file-doc', object: 'file' })),
  http.delete(url('/files/:id'), () =>
    HttpResponse.json({ id: 'file-doc', object: 'file', deleted: true }),
  ),
];

const everything = {
  model: 'gpt-test',
  vectorStoreId: 'vs_kb',
  transcriptionModel: 'transcribe-test',
  attachments: true,
};

describe('diagnose', () => {
  it('proves each feature with one small request and cleans up after itself', async () => {
    server.use(...healthy);
    const checks = await gateway.diagnose(everything);
    expect(checks.every((check) => check.status === 'ok')).toBe(true);
    expect(checks.map((check) => check.title)).toContain('Vector store vs_kb: 12 documents ready.');
    expect(calls).toEqual([
      'GET /models/gpt-test',
      'POST /responses',
      'GET /vector_stores/vs_kb',
      'GET /models/transcribe-test',
      'POST /audio/transcriptions',
      'POST /files',
      'DELETE /files/file-doc',
    ]);
  });

  it("reports the bot's own index through its diagnose()", async () => {
    server.use(...healthy);
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder(), store: memoryKnowledgeStore() });
    const checks = await gateway.diagnose({
      model: 'gpt-test',
      knowledgeIndex: index,
      attachments: false,
    });
    expect(checks.slice(-1)).toEqual([
      {
        status: 'fail',
        title: 'Knowledge index: Never synced: run `askdare kb sync`.',
        fix: 'Run `npx @boldare/askdare kb sync <folder> --index <id>` with the embedder the bot uses.',
      },
    ]);
    const broken: KnowledgeIndex = {
      ...index,
      diagnose: () => Promise.reject(new Error('connect ECONNREFUSED')),
    };
    const failed = await gateway.diagnose({
      model: 'gpt-test',
      knowledgeIndex: broken,
      attachments: false,
    });
    expect(failed.at(-1)).toEqual({
      status: 'fail',
      title: 'The knowledge index could not be checked.',
    });
  });

  it('warns about a chat or transcription model with a shutdown date and keeps checking', async () => {
    server.use(
      http.get(url('/models/gpt-old'), () =>
        HttpResponse.json({
          id: 'gpt-old',
          object: 'model',
          created: 0,
          owned_by: 'openai',
          shutdown_date: '2099-12-11',
        }),
      ),
      http.get(url('/models/transcribe-old'), () =>
        HttpResponse.json({
          id: 'transcribe-old',
          object: 'model',
          created: 0,
          owned_by: 'openai',
          shutdown_date: '2099-02-26T00:00:00Z',
        }),
      ),
      ...healthy,
    );
    const checks = await gateway.diagnose({
      model: 'gpt-old',
      transcriptionModel: 'transcribe-old',
      attachments: false,
    });
    const deprecations = 'https://developers.openai.com/api/docs/deprecations';
    expect(checks.filter((check) => check.status !== 'ok')).toEqual([
      {
        status: 'warn',
        title: 'Model gpt-old is scheduled to shut down on 2099-12-11.',
        fix: `Change model in defineBot to the replacement OpenAI recommends: ${deprecations}`,
      },
      {
        status: 'warn',
        title: 'Model transcribe-old is scheduled to shut down on 2099-02-26.',
        fix: `Change voice.model in defineBot to the replacement OpenAI recommends: ${deprecations}`,
      },
    ]);
    // A warning, not a failure: the model still works, so the other checks run.
    expect(calls).toContain('POST /responses');
    expect(calls).toContain('POST /audio/transcriptions');
  });

  it('treats a null or missing shutdown date as no shutdown', async () => {
    server.use(
      http.get(url('/models/gpt-test'), () =>
        HttpResponse.json({
          id: 'gpt-test',
          object: 'model',
          created: 0,
          owned_by: 'openai',
          shutdown_date: null,
        }),
      ),
      ...healthy,
    );
    const checks = await gateway.diagnose({
      model: 'gpt-test',
      transcriptionModel: 'transcribe-test',
      attachments: false,
    });
    expect(checks).toContainEqual({ status: 'ok', title: 'Model gpt-test is available.' });
    expect(checks).toContainEqual({ status: 'ok', title: 'Model transcribe-test is available.' });
    expect(checks.every((check) => check.status === 'ok')).toBe(true);
  });

  it('keeps an unexpected shutdown date out of the report', async () => {
    server.use(
      http.get(url('/models/:model'), () =>
        HttpResponse.json({
          id: 'gpt-test',
          object: 'model',
          created: 0,
          owned_by: 'openai',
          shutdown_date: 'soon <script>',
        }),
      ),
      ...healthy,
    );
    const [model] = await gateway.diagnose({ model: 'gpt-test', attachments: false });
    expect(model).toMatchObject({
      status: 'warn',
      title: 'Model gpt-test has an announced shutdown date.',
    });
  });

  it('stops at a rejected key and never repeats what OpenAI said about it', async () => {
    server.use(http.get(url('/models/:model'), () => error(401, 'invalid_api_key')));
    const checks = await gateway.diagnose(everything);
    expect(checks).toEqual([
      expect.objectContaining({ status: 'fail', title: 'OpenAI rejected OPENAI_API_KEY.' }),
    ]);
    expect(JSON.stringify(checks)).not.toContain('sk-');
  });

  it('names the apiKey given to openai() instead of OPENAI_API_KEY', async () => {
    server.use(http.get(url('/models/:model'), () => error(401, 'invalid_api_key')));
    const given = createOpenAIGateway({
      apiKey: 'sk-test',
      baseURL: OPENAI_TEST_BASE_URL,
      givenKey: true,
    });
    const checks = await given.diagnose(everything);
    expect(checks).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: 'OpenAI rejected the apiKey given to openai().',
      }),
    ]);
    expect(JSON.stringify(checks)).not.toContain('OPENAI_API_KEY');
  });

  it('tells a missing scope from a rejected key', async () => {
    server.use(
      http.get(url('/models/:model'), () =>
        HttpResponse.json(
          {
            error: {
              message: 'Missing scopes: api.model.read.',
              type: 'invalid_request_error',
              code: null,
            },
          },
          { status: 401 },
        ),
      ),
      http.post(url('/responses'), () =>
        error(401, 'missing_scope', 'Missing scopes: api.responses.write.'),
      ),
      ...healthy,
    );
    const checks = await gateway.diagnose({ model: 'gpt-test', attachments: false });
    expect(checks.slice(0, 2)).toEqual([
      expect.objectContaining({
        status: 'warn',
        title: 'The key may not look up models, so the model name was not checked.',
      }),
      expect.objectContaining({
        status: 'fail',
        title: 'The key may not create responses with gpt-test.',
        fix: 'Allow "Responses API: Write" for the key.',
      }),
    ]);
  });

  it('names the missing model, store and permissions', async () => {
    server.use(
      http.get(url('/models/gpt-test'), () => error(404, 'model_not_found')),
      http.get(url('/vector_stores/:id'), () => error(404, 'not_found')),
      http.post(url('/files'), () => error(429, 'insufficient_quota')),
      ...healthy,
    );
    const checks = await gateway.diagnose(everything);
    const titles = checks.filter((check) => check.status === 'fail').map((check) => check.title);
    expect(titles).toEqual([
      "Model gpt-test isn't available to this OpenAI project.",
      "Vector store vs_kb doesn't exist in this OpenAI project.",
      'The OpenAI project is out of credit or reached its spend limit.',
    ]);
    // No response is attempted with a model the project doesn't have.
    expect(calls).not.toContain('POST /responses');
  });

  it('warns about an empty knowledge base and skips features the bot does not use', async () => {
    server.use(
      http.get(url('/vector_stores/:id'), () =>
        HttpResponse.json({
          id: 'vs_kb',
          object: 'vector_store',
          status: 'completed',
          file_counts: { completed: 0, failed: 0, in_progress: 0, cancelled: 0, total: 0 },
        }),
      ),
      ...healthy,
    );
    const checks = await gateway.diagnose({
      model: 'gpt-test',
      vectorStoreId: 'vs_kb',
      attachments: false,
    });
    expect(checks.at(-1)).toMatchObject({
      status: 'warn',
      title: 'Vector store vs_kb has no searchable documents.',
    });
    expect(calls.some((call) => call.includes('/files') || call.includes('/audio'))).toBe(false);
  });

  describe('model settings (ADR-0036)', () => {
    const recorded = (name: string) =>
      (
        JSON.parse(
          readFileSync(
            new URL('./testing/fixtures/model-setting-rejected.json', import.meta.url),
            'utf8',
          ),
        ) as Record<string, { status: number; body: Record<string, unknown> }>
      )[name];

    it('sends the settings in the dry request and names them when they pass', async () => {
      let body: Record<string, unknown> | undefined;
      server.use(
        http.post(url('/responses'), async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          // A reasoning model may spend 16 tokens thinking: incomplete still proves the settings.
          return HttpResponse.json({
            id: 'resp_1',
            object: 'response',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [],
          });
        }),
        ...healthy,
      );
      const checks = await gateway.diagnose({
        model: 'gpt-test',
        modelSettings: { reasoningEffort: 'low', verbosity: 'low' },
        maxOutputTokens: 1024,
        attachments: false,
      });
      expect(body).toMatchObject({
        max_output_tokens: 16,
        store: false,
        reasoning: { effort: 'low' },
        text: { verbosity: 'low' },
      });
      expect(checks).toContainEqual({
        status: 'ok',
        title:
          'The key can create responses with gpt-test (reasoning.effort: low, verbosity: low).',
      });
      expect(checks.some((check) => check.status !== 'ok')).toBe(false);
    });

    it.each([
      ['effortValue', { reasoningEffort: 'none' }, 'model.reasoning.effort: none'],
      ['verbosityValue', { verbosity: 'low' }, 'model.verbosity: low'],
    ] as const)(
      'fails with the model and the setting it rejected (%s)',
      async (name, settings, named) => {
        const fixture = recorded(name);
        if (!fixture) throw new Error(`No recorded body ${name}.`);
        server.use(
          http.post(url('/responses'), () =>
            HttpResponse.json(fixture.body, { status: fixture.status }),
          ),
          ...healthy,
        );
        const checks = await gateway.diagnose({
          model: 'gpt-test',
          modelSettings: settings,
          attachments: false,
        });
        const failed = checks.find((check) => check.status === 'fail');
        expect(failed?.title).toBe(`Model gpt-test rejected ${named}.`);
        expect(failed?.fix).toContain('https://developers.openai.com/api/docs/models');
        expect(JSON.stringify(checks)).not.toContain('Supported values');
      },
    );

    it('sends neither setting for a bot that sets none', async () => {
      let body: Record<string, unknown> | undefined;
      server.use(
        http.post(url('/responses'), async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({
            id: 'resp_1',
            object: 'response',
            status: 'completed',
            output: [],
          });
        }),
        ...healthy,
      );
      await gateway.diagnose({ model: 'gpt-test', attachments: false });
      expect(body).not.toHaveProperty('reasoning');
      expect(body).not.toHaveProperty('text');
    });

    it.each([
      ['high', 4095, true],
      ['max', 1024, true],
      ['high', 4096, false],
      ['medium', 1024, false],
    ] as const)(
      'warns about effort %s with maxOutputTokens %i: %s',
      async (effort, tokens, warns) => {
        server.use(...healthy);
        const checks = await gateway.diagnose({
          model: 'gpt-test',
          modelSettings: { reasoningEffort: effort },
          maxOutputTokens: tokens,
          attachments: false,
        });
        const warning = checks.find((check) => check.status === 'warn');
        if (!warns) {
          expect(warning).toBeUndefined();
          return;
        }
        expect(warning).toEqual({
          status: 'warn',
          title: `Reasoning effort ${effort} with limits.maxOutputTokens ${tokens}: the model may spend them all on reasoning and answer nothing.`,
          fix: 'Raise limits.maxOutputTokens to at least 4096, or lower model.reasoning.effort.',
        });
      },
    );
  });
});

describe('diagnoseService (ADR-0047, decision 6)', () => {
  const service = (target: ModelGateway, request: ServiceDiagnoseRequest) => {
    if (!target.diagnoseService) throw new Error('An OpenAI gateway checks services.');
    return target.diagnoseService(request);
  };
  const moderations = [
    http.post(url('/moderations'), () =>
      HttpResponse.json({
        id: 'modr_1',
        model: 'moderation-test',
        results: [{ flagged: false, categories: {}, category_scores: {} }],
      }),
    ),
  ];

  it('checks transcription as for a bot, then moderates one short text', async () => {
    let body: unknown;
    server.use(
      http.post(url('/moderations'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 'modr_1', model: 'moderation-test', results: [] });
      }),
      ...healthy,
    );
    const checks = await service(gateway, {
      transcriptionModel: 'transcribe-test',
      moderationModel: 'moderation-test',
    });
    expect(calls).toEqual([
      'GET /models/transcribe-test',
      'POST /audio/transcriptions',
      'POST /moderations',
    ]);
    expect(body).toEqual({ model: 'moderation-test', input: ['askdare doctor'] });
    expect(checks).toEqual([
      { status: 'ok', title: 'Model transcribe-test is available.' },
      { status: 'ok', title: 'The key can transcribe speech.' },
      { status: 'ok', title: 'The key can moderate text with moderation-test.' },
    ]);
  });

  it('checks only what it is asked', async () => {
    server.use(...moderations, ...healthy);
    const checks = await service(gateway, { moderationModel: 'moderation-test' });
    expect(calls).toEqual(['POST /moderations']);
    expect(checks).toEqual([
      { status: 'ok', title: 'The key can moderate text with moderation-test.' },
    ]);
  });

  it('names OPENAI_API_KEY when OpenAI rejects a key from the environment', async () => {
    server.use(http.post(url('/moderations'), () => error(401, 'invalid_api_key')));
    const checks = await service(gateway, { moderationModel: 'moderation-test' });
    expect(checks).toEqual([
      expect.objectContaining({ status: 'fail', title: 'OpenAI rejected OPENAI_API_KEY.' }),
    ]);
    expect(JSON.stringify(checks)).not.toContain('sk-');
  });

  it('names the apiKey given to openai() when OpenAI rejects it', async () => {
    server.use(
      http.get(url('/models/:model'), () => error(401, 'invalid_api_key')),
      http.post(url('/moderations'), () => error(401, 'invalid_api_key')),
    );
    const given = createOpenAIGateway({
      apiKey: 'sk-test',
      baseURL: OPENAI_TEST_BASE_URL,
      givenKey: true,
    });
    const checks = await service(given, {
      transcriptionModel: 'transcribe-test',
      moderationModel: 'moderation-test',
    });
    const rejected = expect.objectContaining({
      status: 'fail',
      title: 'OpenAI rejected the apiKey given to openai().',
    });
    expect(checks).toEqual([rejected, rejected]);
    expect(calls).not.toContain('POST /audio/transcriptions');
    expect(JSON.stringify(checks)).not.toMatch(/OPENAI_API_KEY|sk-/);
  });

  it('points a key that may not moderate to the endpoint', async () => {
    server.use(
      http.post(url('/moderations'), () =>
        error(403, 'insufficient_permissions', 'You have insufficient permissions.'),
      ),
    );
    const checks = await service(gateway, { moderationModel: 'moderation-test' });
    expect(checks).toEqual([
      {
        status: 'fail',
        title: 'The key may not moderate text with moderation-test.',
        fix: 'Let the key call the moderation endpoint, /v1/moderations.',
      },
    ]);
  });
});
