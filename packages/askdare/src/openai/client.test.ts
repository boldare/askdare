import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenAIClient } from './client';

afterEach(() => vi.unstubAllEnvs());

describe('createOpenAIClient()', () => {
  it("uses OpenAI's global endpoint by default", () => {
    vi.stubEnv('OPENAI_BASE_URL', undefined);
    expect(createOpenAIClient({ apiKey: 'sk-test' }).baseURL).toBe('https://api.openai.com/v1');
  });

  // docs/deployment.md#regional-openai-endpoints relies on this: no askdare option is needed.
  it('sends requests to a regional endpoint set in OPENAI_BASE_URL', async () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://eu.api.openai.com/v1');
    const urls: string[] = [];
    const client = createOpenAIClient({
      apiKey: 'sk-test',
      maxRetries: 0,
      fetch: (input) => {
        urls.push(input instanceof Request ? input.url : String(input));
        return Promise.resolve(Response.json({ object: 'list', data: [] }));
      },
    });
    await client.models.list();
    expect(urls).toEqual(['https://eu.api.openai.com/v1/models']);
  });

  it('takes nothing but the key from the environment when the key was given', async () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://proxy.example.com/v1');
    vi.stubEnv('OPENAI_ORG_ID', 'org-env');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj_env');
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Team: a\nAuthorization: Bearer sk-header');
    const sent: { url: string; headers: Headers; redirect: RequestRedirect | undefined }[] = [];
    const client = createOpenAIClient({
      apiKey: 'sk-given',
      givenKey: true,
      refuseRedirects: true,
      maxRetries: 0,
      fetch: (input, init) => {
        sent.push({
          url: String(input),
          headers: new Headers(init?.headers),
          redirect: init?.redirect,
        });
        return Promise.resolve(Response.json({ object: 'list', data: [] }));
      },
    });
    await client.models.list();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(sent[0]?.redirect).toBe('manual');
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer sk-given');
    expect(sent[0]?.headers.get('openai-organization')).toBeNull();
    expect(sent[0]?.headers.get('openai-project')).toBeNull();
    expect(sent[0]?.headers.get('x-team')).toBeNull();
  });

  it('prefers an explicit baseURL over the environment', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://eu.api.openai.com/v1');
    expect(
      createOpenAIClient({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:1/v1' }).baseURL,
    ).toBe('http://127.0.0.1:1/v1');
  });
});
