import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type FakeHubSpot, type FakeHubSpotOptions, fakeHubSpot } from './fake-hubspot';
import { type HubSpotHandoffOptions, hubspotHandoff } from './handoff';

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
const diagnose = (token = TOKEN, options: Partial<HubSpotHandoffOptions> = {}) =>
  hubspotHandoff({ token, ...options }).diagnose();
const PIPELINE_OK = { status: 'ok', title: 'The ticket pipeline 0 has the status 1.' };

describe('the HubSpot checks of askdare doctor', () => {
  it('confirms the key, the unique property and the pipeline, and only reads', async () => {
    const hubspot = setup();
    expect(await diagnose()).toEqual([
      { status: 'ok', title: 'HubSpot takes the key, and askdare_handoff_id holds unique values.' },
      PIPELINE_OK,
    ]);
    expect(hubspot.requests.map(({ method }) => method)).toEqual(['GET', 'GET']);
    expect(hubspot.requests.every(({ body }) => body === undefined)).toBe(true);
  });

  it('fails without the property, and says how to create it', async () => {
    setup({ handoffIdProperty: false });
    expect(await diagnose()).toEqual([
      {
        status: 'fail',
        title: 'The ticket property askdare_handoff_id does not exist in HubSpot.',
        fix: expect.stringContaining('unique values'),
      },
      PIPELINE_OK,
    ]);
  });

  it('fails for a property without unique values', async () => {
    setup({ uniqueValues: false });
    expect(await diagnose()).toEqual([
      expect.objectContaining({
        status: 'fail',
        title: expect.stringContaining("doesn't require unique values"),
      }),
      PIPELINE_OK,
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

  it("fails for a pipeline HubSpot doesn't have, and for a status of another pipeline", async () => {
    setup({ pipelines: { '0': ['1'], sales: ['9'] } });
    expect((await diagnose(TOKEN, { pipeline: 'Sales', stage: '9' }))[1]).toEqual({
      status: 'fail',
      title: "HubSpot doesn't have the ticket pipeline Sales.",
      fix: expect.stringContaining('internal IDs'),
    });
    expect((await diagnose(TOKEN, { pipeline: 'sales', stage: '1' }))[1]).toEqual({
      status: 'fail',
      title: expect.stringContaining('The ticket pipeline sales has no status 1 in HubSpot'),
      fix: expect.stringContaining('internal IDs'),
    });
    expect((await diagnose(TOKEN, { pipeline: 'sales', stage: '9' }))[1]).toMatchObject({
      status: 'ok',
    });
  });

  it('checks the owner when one is set and the key may read owners', async () => {
    setup({ owners: ['77'] });
    expect((await diagnose(TOKEN, { owner: '77' }))[2]).toMatchObject({ status: 'ok' });
    expect((await diagnose(TOKEN, { owner: '78' }))[2]).toEqual({
      status: 'fail',
      title: "HubSpot doesn't have the owner 78.",
      fix: expect.stringContaining('Owners API'),
    });
  });

  it("says that an owner wasn't checked without the scope, which isn't a problem", async () => {
    setup();
    expect((await diagnose(TOKEN, { owner: '77' }))[2]).toEqual({
      status: 'ok',
      title: expect.stringContaining('was not checked'),
    });
  });

  it('warns when only the pipeline has trouble', async () => {
    setup().queue('pipeline', 'server-error');
    expect(await diagnose()).toEqual([
      expect.objectContaining({ status: 'ok' }),
      { status: 'warn', title: expect.stringContaining('The ticket pipeline 0 could not be') },
    ]);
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
