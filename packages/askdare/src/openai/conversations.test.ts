import { delay, HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openaiConversations } from './conversations';
import { testConversations } from './testing/conversations';
import {
  type CapturedRequest,
  conversationsCreateHandler,
  OPENAI_TEST_BASE_URL,
} from './testing/msw';

const server = setupServer();
const { store } = testConversations();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const conversation = (metadata: Record<string, string>) =>
  HttpResponse.json({ id: 'conv_x', object: 'conversation', created_at: 1_700_000_000, metadata });

describe('openaiConversations()', () => {
  it('creates a conversation tagged with its bot and owner', async () => {
    const capture: CapturedRequest = { body: undefined };
    server.use(conversationsCreateHandler('conv_new', capture));
    await expect(store.create({ botId: 'support', owner: 'visitor:v1' })).resolves.toBe('conv_new');
    expect(capture.body).toEqual({
      metadata: { askdare_bot: 'support', askdare_owner: 'visitor:v1' },
    });
  });

  it('reads the bot and owner back, also from conversations of 0.5 and earlier', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_x`, () =>
        conversation({ askdare_bot: 'support', askdare_owner: 'user:abc' }),
      ),
    );
    expect(await store.info('conv_x')).toEqual({
      id: 'conv_x',
      botId: 'support',
      owner: 'user:abc',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      version: 0,
    });
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_x`, () =>
        conversation({ askdare_bot: 'support', askdare_visitor: 'v_old' }),
      ),
    );
    expect(await store.info('conv_x')).toMatchObject({ botId: 'support', owner: 'visitor:v_old' });
  });

  it('answers an unknown conversation with undefined', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_gone`, () =>
        HttpResponse.json({ error: { message: 'not found' } }, { status: 404 }),
      ),
    );
    expect(await store.info('conv_gone')).toBeUndefined();
  });

  it('returns a provider reference as the turn context, without a request', async () => {
    expect(await store.context('conv_x')).toEqual({
      kind: 'provider',
      provider: 'openai',
      ref: 'conv_x',
      version: 0,
    });
  });

  it('appends tool outputs and visitor messages as Responses input items', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${OPENAI_TEST_BASE_URL}/conversations/conv_x/items`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ object: 'list', data: [], has_more: false });
      }),
    );
    await store.append('conv_x', [
      { id: 'i1', type: 'call_output', callId: 'call_1', output: '"shown"' },
      {
        id: 'i2',
        type: 'message',
        role: 'user',
        parts: [
          { type: 'page_context', text: 'Pricing page' },
          { type: 'text', text: 'And this?' },
          { type: 'file', fileId: 'file-img', kind: 'image' },
          { type: 'file', fileId: 'file-pdf', kind: 'pdf' },
        ],
      },
    ]);
    expect(bodies).toEqual([
      {
        items: [
          { type: 'function_call_output', call_id: 'call_1', output: '"shown"' },
          {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: expect.stringMatching(/^\[askdare:page-context\]\n[\s\S]*\nPricing page$/),
              },
              { type: 'input_text', text: 'And this?' },
              { type: 'input_image', file_id: 'file-img', detail: 'high' },
              { type: 'input_file', file_id: 'file-pdf' },
            ],
          },
        ],
      },
    ]);
  });

  it('pages items oldest first, with citations from the stored search results', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_x/items`, ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('order')).toBe('desc');
        expect(url.searchParams.getAll('include[]')).toEqual(['file_search_call.results']);
        return HttpResponse.json({
          object: 'list',
          data: [
            {
              id: 'msg_a',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [
                {
                  type: 'output_text',
                  text: 'Plans start at 10 EUR.',
                  annotations: [{ type: 'file_citation', file_id: 'file-kb', index: 3 }],
                  logprobs: [],
                },
              ],
            },
            {
              id: 'fs_1',
              type: 'file_search_call',
              status: 'completed',
              queries: ['price'],
              results: [
                {
                  file_id: 'file-kb',
                  filename: 'pricing.md',
                  attributes: { title: 'Pricing', url: 'https://example.com/pricing' },
                },
              ],
            },
            {
              id: 'msg_u',
              type: 'message',
              role: 'user',
              status: 'completed',
              content: [{ type: 'input_text', text: 'How much?' }],
            },
          ],
          first_id: 'msg_a',
          last_id: 'msg_u',
          has_more: true,
        });
      }),
    );
    const page = await store.page('conv_x', { limit: 3 });
    expect(page.before).toBe('msg_u');
    expect(page.items.map(({ seq: _seq, at: _at, ...item }) => item)).toEqual([
      { id: 'msg_u', type: 'message', role: 'user', parts: [{ type: 'text', text: 'How much?' }] },
      expect.objectContaining({ id: 'fs_1', type: 'native', provider: 'openai' }),
      {
        id: 'msg_a',
        type: 'message',
        role: 'assistant',
        parts: [
          {
            type: 'text',
            text: 'Plans start at 10 EUR.',
            citations: [{ title: 'Pricing', url: 'https://example.com/pricing' }],
          },
        ],
      },
    ]);
  });

  it('treats an already deleted conversation as deleted', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_gone/items`, () =>
        HttpResponse.json({ error: { message: 'not found' } }, { status: 404 }),
      ),
      http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_gone`, () =>
        HttpResponse.json({ error: { message: 'not found' } }, { status: 404 }),
      ),
    );
    await expect(store.delete('conv_gone')).resolves.toEqual({ fileIds: [] });
  });

  it('returns the files the visitor attached, collected before deleting', async () => {
    const calls: string[] = [];
    const userMessage = (id: string, content: unknown[]) => ({
      id,
      type: 'message',
      role: 'user',
      status: 'completed',
      content,
    });
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_f/items`, () => {
        calls.push('list');
        return HttpResponse.json({
          object: 'list',
          data: [
            userMessage('msg_2', [
              { type: 'input_text', text: 'And this?' },
              { type: 'input_file', file_id: 'file-pdf' },
            ]),
            userMessage('msg_1', [
              { type: 'input_image', file_id: 'file-img', detail: 'high' },
              { type: 'input_image', file_id: 'file-img', detail: 'high' },
            ]),
          ],
          first_id: 'msg_2',
          last_id: 'msg_1',
          has_more: false,
        });
      }),
      http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_f`, () => {
        calls.push('delete');
        return HttpResponse.json({ id: 'conv_f', deleted: true, object: 'conversation.deleted' });
      }),
    );
    const { fileIds } = await store.delete('conv_f');
    expect(calls).toEqual(['list', 'delete']);
    expect([...fileIds].sort()).toEqual(['file-img', 'file-pdf']);
  });

  it('still deletes the conversation when listing its files fails, leaving them to expire', async () => {
    let deleted = false;
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_x/items`, () =>
        HttpResponse.json({ error: { message: 'boom' } }, { status: 500 }),
      ),
      http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_x`, () => {
        deleted = true;
        return HttpResponse.json({ id: 'conv_x', deleted: true, object: 'conversation.deleted' });
      }),
    );
    await expect(store.delete('conv_x')).resolves.toEqual({ fileIds: [] });
    expect(deleted).toBe(true);
  });

  describe('diagnose() for askdare doctor', () => {
    const created = () =>
      http.post(`${OPENAI_TEST_BASE_URL}/conversations`, () =>
        HttpResponse.json({ id: 'conv_doc', object: 'conversation', created_at: 0, metadata: {} }),
      );

    it('creates a test conversation and deletes it again', async () => {
      const calls: string[] = [];
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/conversations`, ({ request }) => {
          calls.push('create');
          return request.json().then((body) => {
            expect(body).toEqual({ metadata: { askdare_doctor: 'true' } });
            return HttpResponse.json({ id: 'conv_doc', object: 'conversation', created_at: 0 });
          });
        }),
        http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_doc`, () => {
          calls.push('delete');
          return HttpResponse.json({ id: 'conv_doc', deleted: true });
        }),
      );
      expect(await store.diagnose?.()).toEqual([
        { status: 'ok', title: 'The key can create and delete conversations.' },
      ]);
      expect(calls).toEqual(['create', 'delete']);
    });

    it('names the missing permission', async () => {
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/conversations`, () =>
          HttpResponse.json(
            {
              error: {
                message: 'no',
                type: 'invalid_request_error',
                code: 'insufficient_permissions',
              },
            },
            { status: 403 },
          ),
        ),
      );
      expect(await store.diagnose?.()).toEqual([
        {
          status: 'fail',
          title: 'The key may not create conversations.',
          fix: 'Give the key write access to conversations; chat history lives there.',
        },
      ]);
    });

    it('tries again to delete the test conversation when the first delete fails', async () => {
      let deletes = 0;
      server.use(
        created(),
        http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_doc`, () => {
          deletes += 1;
          return deletes === 1
            ? HttpResponse.json(
                { error: { message: 'boom', type: 'server_error', code: 'server_error' } },
                { status: 500 },
              )
            : HttpResponse.json({ id: 'conv_doc', deleted: true });
        }),
      );
      expect(await store.diagnose?.()).toEqual([
        { status: 'fail', title: 'Could not delete conversations (HTTP 500, server_error).' },
      ]);
      expect(deletes).toBe(2);
    });

    it("ends a hanging request when doctor's time limit does", async () => {
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/conversations`, async () => {
          await delay('infinite');
          return HttpResponse.json({});
        }),
      );
      const started = Date.now();
      expect(await store.diagnose?.(AbortSignal.timeout(50))).toEqual([
        {
          status: 'fail',
          title: 'The OpenAI API did not answer in time to create conversations.',
          fix: 'Run doctor again. If it keeps timing out, check the OpenAI status page and the network between this server and OpenAI.',
        },
      ]);
      // Far below the client's own 20-second timeout.
      expect(Date.now() - started).toBeLessThan(2_000);
    });

    it('still deletes the test conversation when the delete times out', async () => {
      let deletes = 0;
      server.use(
        created(),
        http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_doc`, async () => {
          deletes += 1;
          if (deletes === 1) await delay('infinite');
          return HttpResponse.json({ id: 'conv_doc', deleted: true });
        }),
      );
      expect(await store.diagnose?.(AbortSignal.timeout(50))).toEqual([
        expect.objectContaining({
          status: 'fail',
          title: 'The OpenAI API did not answer in time to delete conversations.',
        }),
      ]);
      await expect.poll(() => deletes).toBe(2);
    });

    it("leaves a missing key to the bots' own checks", async () => {
      const keyless = openaiConversations({});
      const key = process.env['OPENAI_API_KEY'];
      delete process.env['OPENAI_API_KEY'];
      try {
        expect(await keyless.diagnose?.()).toEqual([]);
      } finally {
        if (key !== undefined) process.env['OPENAI_API_KEY'] = key;
      }
    });
  });

  describe('baseURL (ADR-0051, decision 13)', () => {
    /** Answers a retrieve at `base`, recording the key it came with. */
    const retrieveAt = (base: string, keys: (string | null)[]) =>
      http.get(`${base}/conversations/conv_x`, ({ request }) => {
        keys.push(request.headers.get('authorization'));
        return conversation({ askdare_bot: 'support', askdare_owner: 'visitor:v1' });
      });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('sends every request, with its key, to the address given', async () => {
      const keys: (string | null)[] = [];
      server.use(retrieveAt('https://old-project.openai.test/v1', keys));
      const old = openaiConversations({
        apiKey: 'sk-old-project',
        baseURL: 'https://old-project.openai.test/v1/',
      });
      expect(await old.info('conv_x')).toMatchObject({ botId: 'support', owner: 'visitor:v1' });
      expect(keys).toEqual(['Bearer sk-old-project']);
    });

    it("sends another project nothing of the environment's: no organization, project or headers", async () => {
      vi.stubEnv('OPENAI_ORG_ID', 'org-new');
      vi.stubEnv('OPENAI_PROJECT_ID', 'proj_new');
      vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Proxy-Token: of-the-new-one');
      const sent: Record<string, string | null>[] = [];
      const base = 'https://old-project.openai.test/v1';
      const names = ['openai-organization', 'openai-project', 'x-proxy-token'];
      for (const address of [base, 'https://api.openai.com/v1']) {
        server.use(
          http.get(`${address}/conversations/conv_x`, ({ request }) => {
            sent.push(Object.fromEntries(names.map((name) => [name, request.headers.get(name)])));
            return conversation({ askdare_bot: 'support', askdare_owner: 'visitor:v1' });
          }),
        );
      }
      await openaiConversations({ apiKey: 'sk-old-project', baseURL: base }).info('conv_x');
      // The app's own project, whose key they belong to, still gets them.
      await openaiConversations({ apiKey: 'sk-own' }).info('conv_x');
      expect(sent).toEqual([
        { 'openai-organization': null, 'openai-project': null, 'x-proxy-token': null },
        {
          'openai-organization': 'org-new',
          'openai-project': 'proj_new',
          'x-proxy-token': 'of-the-new-one',
        },
      ]);
    });

    it('takes plain http only on this machine', async () => {
      for (const base of ['http://localhost:4010/v1', 'http://127.0.0.1:4010/v1']) {
        const keys: (string | null)[] = [];
        server.use(retrieveAt(base, keys));
        const local = openaiConversations({ apiKey: 'sk-local', baseURL: base });
        expect((await local.info('conv_x'))?.botId).toBe('support');
        expect(keys).toEqual(['Bearer sk-local']);
      }
      expect(() => openaiConversations({ baseURL: 'http://[::1]:4010/v1' })).not.toThrow();
    });

    it('refuses an address that would expose the key or the conversations, when it is called', () => {
      // Built at run time: secret scanners report a literal URL with a password in it.
      const withPassword = Object.assign(new URL('https://api.example.com/v1'), {
        username: 'user',
        password: 'not-a-secret',
      }).href;
      for (const baseURL of [
        'http://api.example.com/v1',
        'ftp://api.example.com/v1',
        withPassword,
        'https://api.example.com/v1?key=sk-x',
        'api.example.com/v1',
        '',
      ]) {
        expect(() => openaiConversations({ apiKey: 'sk-test', baseURL })).toThrow(TypeError);
        expect(() => openaiConversations({ apiKey: 'sk-test', baseURL })).toThrow(/baseURL/);
      }
    });

    it('leaves the address to OPENAI_BASE_URL without one, as before', async () => {
      vi.stubEnv('OPENAI_BASE_URL', 'https://from-the-environment.openai.test/v1');
      const keys: (string | null)[] = [];
      server.use(retrieveAt('https://from-the-environment.openai.test/v1', keys));
      const store = openaiConversations({ apiKey: 'sk-env' });
      expect((await store.info('conv_x'))?.owner).toBe('visitor:v1');
      expect(keys).toEqual(['Bearer sk-env']);
    });
  });
});
