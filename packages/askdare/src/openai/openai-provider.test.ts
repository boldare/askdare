import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { botOf, defineBot } from '../bot/define-bot';
import { AskdareError } from '../errors';
import { botGateways } from '../next/bot-gateways';
import { explain } from '../server/explain';
import { type OpenAIProviderOptions, openai } from './openai-provider';
import { resolveHandle } from './profiles/model-provider';

const KEY = 'sk-proj-givenToOpenAIFactoryKey123';
const bot = botOf(defineBot({ id: 'support', model: 'gpt-test', instructions: 'Be brief.' }));

const gatewayOf = (options?: OpenAIProviderOptions) =>
  botGateways({
    provider: resolveHandle(openai(options)),
    openaiApiKey: undefined,
    setup: () => ({ conversations: undefined, files: false, eval: undefined }),
  }).gatewayFor(bot);

let fetched: MockInstance<typeof fetch>;
let answer: () => Response;

const requests = () =>
  fetched.mock.calls.map(([input, init]) => ({
    url: String(input),
    headers: new Headers(init?.headers),
    redirect: init?.redirect,
  }));

const model = () =>
  Response.json({ id: 'gpt-test', object: 'model', created: 0, owned_by: 'openai' });

beforeEach(() => {
  answer = model;
  fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer());
  vi.stubEnv('OPENAI_API_KEY', 'sk-proj-fromTheEnvironment');
  vi.stubEnv('OPENAI_BASE_URL', 'https://proxy.example.com/v1');
  vi.stubEnv('OPENAI_ORG_ID', 'org-fromTheEnvironment');
  vi.stubEnv('OPENAI_PROJECT_ID', 'proj_fromTheEnvironment');
  vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Team: support\nAuthorization: Bearer sk-proj-header');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('openai() options', () => {
  it.each<[string, unknown, RegExp]>([
    ['an unknown option', { key: KEY }, /openai\(\): key is not an option; use apiKey, baseURL/],
    ['an http address', { baseURL: 'http://api.example.com/v1' }, /baseURL must be an https URL/],
    ['a user name', { baseURL: 'https://me:pw@api.example.com/v1' }, /baseURL/],
    ['a query', { baseURL: 'https://api.example.com/v1?key=1' }, /baseURL/],
    ['no URL', { baseURL: 'api.openai.com' }, /baseURL/],
  ])('refuses %s', (_, options, message) => {
    expect(() => openai(options as OpenAIProviderOptions)).toThrow(TypeError);
    expect(() => openai(options as OpenAIProviderOptions)).toThrow(message);
  });

  it('accepts this machine over http', () => {
    expect(() => openai({ baseURL: 'http://localhost:8080/v1' })).not.toThrow();
    expect(() => openai({ baseURL: 'http://127.0.0.1:8080/v1' })).not.toThrow();
  });

  it('shows no key when printed', () => {
    const provider = openai({ apiKey: KEY });
    expect(`${inspect(provider, { depth: null })}${JSON.stringify(provider)}`).not.toContain(KEY);
    expect(Object.keys(provider)).toEqual([]);
  });

  it('records whether a key was given', () => {
    expect(resolveHandle(openai())).toMatchObject({ kind: 'openai', keyGiven: false });
    expect(resolveHandle(openai({ apiKey: undefined }))).toMatchObject({ keyGiven: true });
    expect(resolveHandle(openai({ apiKey: KEY }))).toMatchObject({
      label: 'OpenAI',
      keyVariable: 'OPENAI_API_KEY',
    });
  });
});

describe('a client with a given key', () => {
  it('sends only that key to OpenAI, whatever the environment says', async () => {
    const gateway = await gatewayOf({ apiKey: KEY });
    await gateway.diagnose({ model: 'gpt-test', attachments: false });
    const [first, ...rest] = requests();
    expect(first?.url).toBe('https://api.openai.com/v1/models/gpt-test');
    for (const request of [first, ...rest]) {
      expect(request?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
      expect(request?.headers.get('openai-organization')).toBeNull();
      expect(request?.headers.get('openai-project')).toBeNull();
      expect(request?.headers.get('x-team')).toBeNull();
    }
  });

  it('sends it to baseURL, without its trailing slash', async () => {
    const gateway = await gatewayOf({ apiKey: KEY, baseURL: 'https://eu.api.openai.com/v1/' });
    await gateway.diagnose({ model: 'gpt-test', attachments: false });
    expect(requests()[0]?.url).toBe('https://eu.api.openai.com/v1/models/gpt-test');
  });

  it.each<[string, OpenAIProviderOptions]>([
    ['empty', { apiKey: '' }],
    ['undefined', { apiKey: undefined }],
  ])('refuses a key given %s, and sends nothing', async (_, options) => {
    const failure = await gatewayOf(options).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AskdareError);
    expect(failure).toMatchObject({ code: 'bot_unavailable' });
    const cause = String((failure as AskdareError).cause);
    expect(cause).toBe('[askdare] Bot "support": the apiKey given to openai() is empty.');
    expect(explain(failure as AskdareError)).not.toMatch(/OPENAI_API_KEY|\.env/);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('a client without a key', () => {
  it('reads OPENAI_API_KEY and OPENAI_BASE_URL', async () => {
    // Without a given key, the client is the one OpenAI gets without provider, custom headers too.
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', '');
    const gateway = await gatewayOf();
    await gateway.diagnose({ model: 'gpt-test', attachments: false });
    const [first] = requests();
    expect(first?.url).toBe('https://proxy.example.com/v1/models/gpt-test');
    expect(first?.headers.get('authorization')).toBe('Bearer sk-proj-fromTheEnvironment');
  });

  it('takes baseURL over OPENAI_BASE_URL', async () => {
    const gateway = await gatewayOf({ baseURL: 'https://eu.api.openai.com/v1' });
    await gateway.diagnose({ model: 'gpt-test', attachments: false });
    expect(requests()[0]?.url).toBe('https://eu.api.openai.com/v1/models/gpt-test');
  });
});

describe('redirects', () => {
  it('follows none, and explains the 3xx', async () => {
    answer = () => new Response(null, { status: 307, headers: { location: 'http://evil.test/' } });
    const gateway = await gatewayOf({ apiKey: KEY });
    const failure = await gateway
      .moderate?.({ model: 'omni-moderation', input: ['Hi'], signal: AbortSignal.timeout(5_000) })
      .catch((error: unknown) => error);
    expect(fetched).toHaveBeenCalledOnce();
    expect(requests()[0]?.redirect).toBe('manual');
    expect(failure).toMatchObject({ code: 'bot_unavailable' });
    expect(explain(failure as AskdareError)).toContain('Check baseURL in openai()');
  });
});
