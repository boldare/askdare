import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type FakeHubSpot, type FakeHubSpotOptions, fakeHubSpot } from './fake-hubspot';
import { hubspotHandoff } from './handoff';

const TOKEN = 'test-service-key-for-the-fake';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function setup(options: Partial<FakeHubSpotOptions> = {}): FakeHubSpot {
  const hubspot = fakeHubSpot({ token: TOKEN, ...options });
  server.use(...hubspot.handlers);
  return hubspot;
}
const diagnose = (token = TOKEN) => hubspotHandoff({ token }).diagnose();

describe('the HubSpot checks of askdare doctor', () => {
  it('confirms the key and the unique property with one read', async () => {
    const hubspot = setup();
    expect(await diagnose()).toEqual([
      { status: 'ok', title: 'HubSpot takes the key, and askdare_handoff_id holds unique values.' },
    ]);
    expect(hubspot.requests.map(({ method }) => method)).toEqual(['GET']);
    expect(hubspot.requests[0]?.body).toBeUndefined();
  });

  it('fails without the property, and says how to create it', async () => {
    setup({ handoffIdProperty: false });
    expect(await diagnose()).toEqual([
      {
        status: 'fail',
        title: 'The ticket property askdare_handoff_id does not exist in HubSpot.',
        fix: expect.stringContaining('unique values'),
      },
    ]);
  });

  it('fails for a property without unique values', async () => {
    setup({ uniqueValues: false });
    expect(await diagnose()).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: expect.stringContaining("doesn't require unique values"),
      }),
    ]);
  });

  it('fails for a refused key, without quoting it', async () => {
    setup();
    const checks = await diagnose('another-key');
    expect(checks).toEqual([
      expect.objectContaining({ status: 'fail', title: expect.stringContaining('401') }),
    ]);
    expect(JSON.stringify(checks)).not.toContain('another-key');
  });

  it.each(['server-error', 'network-error', 'redirect'] as const)(
    'only warns when HubSpot has trouble: %s',
    async (answer) => {
      setup().queue('property', answer);
      expect(await diagnose()).toEqual([
        { status: 'warn', title: expect.stringContaining('HubSpot could not be checked.') },
      ]);
    },
  );
});
