import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import OpenAI from 'openai';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AskdareError } from '../errors';
import { createOpenAIGateway } from './gateway';
import { OPENAI_TEST_BASE_URL } from './testing/msw';
import { listVectorStoreFiles } from './vector-store-files';

const server = setupServer();
let client: OpenAI;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  client = new OpenAI({ apiKey: 'sk-test', baseURL: OPENAI_TEST_BASE_URL, maxRetries: 0 });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const file = (id: string, attributes: Record<string, unknown> | null, status = 'completed') => ({
  id,
  object: 'vector_store.file',
  status,
  attributes,
});

describe('listVectorStoreFiles', () => {
  it('follows every page and reads the attributes kb sync writes', async () => {
    const afters: (string | null)[] = [];
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/vector_stores/vs_1/files`, ({ request }) => {
        const after = new URL(request.url).searchParams.get('after');
        afters.push(after);
        if (after === null) {
          return HttpResponse.json({
            object: 'list',
            data: [
              file('file-1', {
                path: 'pricing.md',
                sha256: 'a1',
                title: 'Pricing',
                url: 'https://example.test/pricing',
              }),
            ],
            first_id: 'file-1',
            last_id: 'file-1',
            has_more: true,
          });
        }
        return HttpResponse.json({
          object: 'list',
          data: [file('file-2', { path: 42, sha256: 'b2' }, 'in_progress'), file('file-3', null)],
          first_id: 'file-2',
          last_id: 'file-3',
          has_more: false,
        });
      }),
    );
    expect(await listVectorStoreFiles(client, 'vs_1')).toEqual([
      {
        fileId: 'file-1',
        status: 'completed',
        path: 'pricing.md',
        sha256: 'a1',
        title: 'Pricing',
        url: 'https://example.test/pricing',
      },
      {
        fileId: 'file-2',
        status: 'in_progress',
        path: undefined,
        sha256: 'b2',
        title: undefined,
        url: undefined,
      },
      {
        fileId: 'file-3',
        status: 'completed',
        path: undefined,
        sha256: undefined,
        title: undefined,
        url: undefined,
      },
    ]);
    expect(afters).toEqual([null, 'file-1']);
  });

  it('rejects, requesting no further page, when its signal aborts', async () => {
    const run = new AbortController();
    const afters: (string | null)[] = [];
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/vector_stores/vs_1/files`, ({ request }) => {
        const after = new URL(request.url).searchParams.get('after');
        afters.push(after);
        // The eval request that asked goes away while the first page loads.
        if (after === null) run.abort();
        const id = after === null ? 'file-1' : 'file-2';
        return HttpResponse.json({
          object: 'list',
          data: [file(id, { path: `${id}.md`, sha256: 'a1' })],
          first_id: id,
          last_id: id,
          has_more: after === null,
        });
      }),
    );
    await expect(listVectorStoreFiles(client, 'vs_1', run.signal)).rejects.toThrow();
    expect(afters).toEqual([null]);
  });

  it('is the gateway’s vectorStoreFiles, which maps errors as the other methods do', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/vector_stores/vs_1/files`, () =>
        HttpResponse.json({ object: 'list', data: [], has_more: false }),
      ),
      http.get(`${OPENAI_TEST_BASE_URL}/vector_stores/vs_gone/files`, () =>
        HttpResponse.json({ error: { message: 'No vector store found' } }, { status: 404 }),
      ),
    );
    const gateway = createOpenAIGateway({
      apiKey: 'sk-test',
      baseURL: OPENAI_TEST_BASE_URL,
      maxRetries: 0,
    });
    const signal = AbortSignal.timeout(5_000);
    expect(await gateway.vectorStoreFiles?.({ vectorStoreId: 'vs_1', signal })).toEqual([]);
    const failed = await gateway
      .vectorStoreFiles?.({ vectorStoreId: 'vs_gone', signal })
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(AskdareError);
    expect((failed as AskdareError).code).toBe('upstream_error');
    expect(((failed as AskdareError).cause as { status?: unknown }).status).toBe(404);
  });
});
