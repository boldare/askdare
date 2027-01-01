import { afterEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, POST } from './route';

// The end-to-end tests' own console must not exist on the public site.
const URL_OF = 'https://example.com/api/e2e-console/admin';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the console for the end-to-end tests', () => {
  it.each([
    ['the flag', { ASKDARE_E2E_CONSOLE: undefined, ASKDARE_MODEL: 'test-model' }],
    ["the flag's exact value", { ASKDARE_E2E_CONSOLE: 'true', ASKDARE_MODEL: 'test-model' }],
    ['a model', { ASKDARE_E2E_CONSOLE: '1', ASKDARE_MODEL: undefined }],
  ])('answers 404 to every method without %s', async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    for (const [method, handle] of Object.entries({ GET, POST, DELETE })) {
      expect((await handle(new Request(URL_OF, { method }))).status, method).toBe(404);
    }
  });

  it('hands the request to the console with both', async () => {
    vi.stubEnv('ASKDARE_E2E_CONSOLE', '1');
    vi.stubEnv('ASKDARE_MODEL', 'test-model');
    // Without an API key the handler answers 503, which is its own answer and not the route's.
    expect((await GET(new Request(URL_OF))).status).not.toBe(404);
  });

  it('lets colleagues join the chats of the spec’s bots, never of the visual tests’ bot', async () => {
    vi.stubEnv('ASKDARE_E2E_CONSOLE', '1');
    vi.stubEnv('ASKDARE_MODEL', 'test-model');
    const config = async (bot: string) => {
      const response = await GET(new Request(`https://example.com/api/e2e-console/config/${bot}`));
      expect(response.status, bot).toBe(200);
      return (await response.json()) as { liveJoin?: unknown };
    };
    expect((await config('console-desktop')).liveJoin).toEqual({ checkSeconds: 5 });
    expect((await config('console-phone')).liveJoin).toEqual({ checkSeconds: 5 });
    expect(await config('console-visual')).not.toHaveProperty('liveJoin');
  });
});
