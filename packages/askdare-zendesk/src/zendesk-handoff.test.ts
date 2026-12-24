import type { ChatHandoffReport } from '@boldare/askdare/next';
import { HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeZendesk, fakeZendesk, type ScriptedAnswer } from './fake-zendesk';
import { ZENDESK_SCOPE } from './token';
import { ZendeskHandoffError } from './zendesk-error';
import {
  createZendeskHandoff,
  type ZendeskHandoffOptions,
  zendeskHandoff,
} from './zendesk-handoff';

const SECRET = 'zd-secret-4f9a1c';
const VISITOR_TEXT = 'my account number is 12345, please call me';
const options: ZendeskHandoffOptions = {
  subdomain: 'acme',
  clientId: 'askdare_client',
  clientSecret: SECRET,
};
const FAST = { budgetMs: 1500, timeoutMs: 200, retryDelayMs: 20, minRetryMs: 100 };
const GENERIC_TOKEN_HINT =
  'Check that the OAuth client is confidential and that its agent is active.';

const report: ChatHandoffReport = {
  id: 'hof_1',
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: 1_790_000_000_000,
  trigger: 'model',
  reason: 'complaint',
  visitor: 'v_abc',
  conversationId: 'conv_1',
  available: true,
  contact: { email: 'anna@example.com', name: 'Anna' },
  summary: VISITOR_TEXT,
  transcript: [{ role: 'user', text: VISITOR_TEXT }],
};

const server = setupServer();
let zendesk: FakeZendesk;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  zendesk = fakeZendesk({
    subdomain: 'acme',
    clientId: 'askdare_client',
    clientSecret: SECRET,
    groups: [123],
  });
  server.use(...zendesk.handlers);
});
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const handoff = (overrides: Partial<ZendeskHandoffOptions> = {}) =>
  createZendeskHandoff({ ...options, ...overrides }, FAST);

async function failure(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ZendeskHandoffError);
  expect((error as Error).name).toBe('ZendeskHandoffError');
  return error as Error;
}

const json = (body: string): Record<string, unknown> => JSON.parse(body) as Record<string, unknown>;

/** An answer that moves the clock before it comes, as from a slow Zendesk. */
const slow =
  (ms: number, answer: () => Response = () => new HttpResponse(null, { status: 503 })) =>
  (): Response => {
    vi.setSystemTime(Date.now() + ms);
    return answer();
  };

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe('zendeskHandoff options', () => {
  it.each<[string, Partial<ZendeskHandoffOptions>, RegExp]>([
    ['a host', { subdomain: 'acme.zendesk.com' }, /`subdomain` takes the subdomain only/],
    ['a URL', { subdomain: 'https://acme' }, /`subdomain` must be letters, digits and hyphens/],
    ['an empty subdomain', { subdomain: '' }, /`subdomain` must be/],
    ['a leading hyphen', { subdomain: '-acme' }, /`subdomain` must be/],
    ['a long subdomain', { subdomain: 'a'.repeat(64) }, /`subdomain` must be/],
    ['an empty clientId', { clientId: '' }, /`clientId` must be a non-empty string on one line/],
    ['a clientId on two lines', { clientId: 'a\nb' }, /`clientId` must be/],
    ['an empty secret', { clientSecret: '' }, /`clientSecret` must be a non-empty string/],
    ['a secret on two lines', { clientSecret: `${SECRET}\r\n` }, /`clientSecret` must be/],
    [
      'a secret with a line separator',
      { clientSecret: `${SECRET}${String.fromCharCode(0x2028)}x` },
      /`clientSecret` must be/,
    ],
    ['a zero groupId', { groupId: 0 }, /`groupId` must be a positive whole number/],
    ['a fractional groupId', { groupId: 1.5 }, /`groupId` must be/],
    ['an unsafe groupId', { groupId: 2 ** 60 }, /`groupId` must be/],
    ['an empty tag', { tags: [''] }, /`tags` must be a list of non-empty tags/],
    ['a tag with a space', { tags: ['live chat'] }, /`tags` must be/],
    ['a tag with a comma', { tags: ['a,b'] }, /`tags` must be/],
    ['tags as text', { tags: 'askdare' as unknown as string[] }, /`tags` must be a list/],
  ])('refuses %s', (_, overrides, message) => {
    let thrown: unknown;
    try {
      zendeskHandoff({ ...options, ...overrides });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect((thrown as Error).message).toMatch(/^\[askdare\] zendeskHandoff: /);
    expect((thrown as Error).message).toMatch(message);
    expect((thrown as Error).message).not.toContain(SECRET);
  });

  it.each(['subdomain', 'clientId', 'clientSecret'] as const)(
    'refuses a missing %s, as from an unset variable',
    (name) => {
      const missing = { ...options, [name]: undefined } as unknown as ZendeskHandoffOptions;
      expect(() => zendeskHandoff(missing)).toThrow(new RegExp(`\`${name}\` must be`));
    },
  );

  it('accepts a mixed-case subdomain, empty tags and makes no request', async () => {
    const send = zendeskHandoff({ ...options, subdomain: 'ACME', tags: [], groupId: 123 });
    expect(zendesk.tokenRequests).toHaveLength(0);
    await send(report);
    expect(zendesk.tickets[0]?.fields['tags']).toEqual(['complaint']);
  });

  it('keeps its own copy of the tags', async () => {
    const tags = ['chat'];
    const send = handoff({ tags });
    tags.push('changed');
    await send(report);
    expect(zendesk.tickets[0]?.fields['tags']).toEqual(['chat', 'complaint']);
  });
});

describe('the token', () => {
  it('exchanges the client credentials as JSON and sends the token as Bearer', async () => {
    await handoff()(report);

    expect(zendesk.tokenRequests).toHaveLength(1);
    const exchange = zendesk.tokenRequests[0];
    expect(exchange?.headers.get('content-type')).toBe('application/json');
    expect(exchange?.headers.get('accept')).toBe('application/json');
    expect(json(exchange?.body ?? '')).toEqual({
      grant_type: 'client_credentials',
      client_id: 'askdare_client',
      client_secret: SECRET,
      scope: ZENDESK_SCOPE,
      expires_in: 1800,
    });
    expect(ZENDESK_SCOPE).toBe('tickets:write');
    const ticket = zendesk.ticketRequests[0];
    expect(ticket?.headers.get('authorization')).toBe(`Bearer ${zendesk.issued[0]}`);
    expect(ticket?.headers.get('content-type')).toBe('application/json');
    expect(ticket?.headers.get('accept')).toBe('application/json');
  });

  it('exchanges once for several handoffs', async () => {
    const send = handoff();
    await send(report);
    await send({ ...report, id: 'hof_2' });
    await send({ ...report, id: 'hof_3' });

    expect(zendesk.tokenRequests).toHaveLength(1);
    expect(zendesk.tickets).toHaveLength(3);
  });

  it('shares one exchange between handoffs at the same time', async () => {
    const send = handoff();
    await Promise.all(['a', 'b', 'c'].map((id) => send({ ...report, id })));

    expect(zendesk.tokenRequests).toHaveLength(1);
    expect(zendesk.tickets).toHaveLength(3);
  });

  it('keeps one cache per instance', async () => {
    await handoff()(report);
    await handoff()({ ...report, id: 'hof_2' });
    expect(zendesk.tokenRequests).toHaveLength(2);
  });

  it('exchanges again shortly before the token expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const send = handoff();
    await send(report);
    vi.setSystemTime(Date.now() + 1800_000 - 61_000);
    await send({ ...report, id: 'hof_2' });
    expect(zendesk.tokenRequests).toHaveLength(1);

    vi.setSystemTime(Date.now() + 2000);
    await send({ ...report, id: 'hof_3' });
    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.ticketRequests[2]?.headers.get('authorization')).toBe(
      `Bearer ${zendesk.issued[1]}`,
    );
  });

  it.each([
    ['no expires_in', { access_token: 'given', token_type: 'bearer' }],
    ['expires_in: null', { access_token: 'given', expires_in: null }],
  ])('assumes 30 minutes for an answer with %s', async (_, body) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const send = handoff();
    zendesk.script('token', { status: 200, body });
    zendesk.script('tickets', { status: 201 }, { status: 201 }, { status: 201 });
    await send(report);
    vi.setSystemTime(Date.now() + 1700_000);
    await send({ ...report, id: 'hof_2' });
    expect(zendesk.tokenRequests).toHaveLength(1);
    vi.setSystemTime(Date.now() + 100_000);
    await send({ ...report, id: 'hof_3' });
    expect(zendesk.tokenRequests).toHaveLength(2);
  });

  it.each<[string, ScriptedAnswer]>([
    ['no token', { status: 200, body: { token_type: 'bearer' } }],
    ['an empty token', { status: 200, body: { access_token: '' } }],
    ['a zero lifetime', { status: 200, body: { access_token: 'given', expires_in: 0 } }],
    ['a lifetime as text', { status: 200, body: { access_token: 'given', expires_in: '1800' } }],
    [
      'an endless lifetime',
      () =>
        new HttpResponse('{"access_token":"given","expires_in":1e400}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    ['null', { status: 200, body: null }],
    ['no JSON', { status: 200 }],
  ])('fails on an answer with %s', async (_, answer) => {
    zendesk.script('token', answer);
    const error = await failure(handoff()(report));
    expect(error.message).toBe('Zendesk answered the token request with no usable token.');
    expect(zendesk.ticketRequests).toHaveLength(0);
  });

  it('does not cache a failed exchange', async () => {
    const send = handoff();
    zendesk.script('token', { status: 401, body: { error: 'invalid_client' } });
    await failure(send(report));
    await send(report);

    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('retries after a ticket 401 without waiting', async () => {
    const send = createZendeskHandoff(options, { ...FAST, retryDelayMs: 1000, budgetMs: 3000 });
    await send(report);
    zendesk.revokeTokens();
    const startedAt = performance.now();
    await send({ ...report, id: 'hof_2' });

    expect(zendesk.ticketRequests).toHaveLength(3);
    expect(performance.now() - startedAt).toBeLessThan(300);
  });

  it('refreshes a cached token once after a ticket 401', async () => {
    const send = handoff();
    await send(report);
    zendesk.revokeTokens();
    await send({ ...report, id: 'hof_2' });

    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.ticketRequests).toHaveLength(3);
    expect(zendesk.tickets).toHaveLength(2);
    expect(zendesk.ticketRequests[2]?.headers.get('authorization')).toBe(
      `Bearer ${zendesk.issued[1]}`,
    );
  });

  it('keeps the token another handoff refreshed when a late 401 drops the old one', async () => {
    const send = handoff();
    await send(report);
    // Both handoffs hold the cached token. The second 401 arrives after the first handoff refreshed.
    zendesk.script('tickets', { status: 401 }, async () => {
      await pause(100);
      return new HttpResponse(null, { status: 401 });
    });
    await Promise.all([send({ ...report, id: 'hof_2' }), send({ ...report, id: 'hof_3' })]);
    expect(zendesk.tokenRequests).toHaveLength(2);

    await send({ ...report, id: 'hof_4' });
    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(4);
  });

  it('throws on a 401 after the refresh', async () => {
    const send = handoff();
    await send(report);
    zendesk.script('tickets', { status: 401 }, { status: 401 });
    const error = await failure(send({ ...report, id: 'hof_2' }));

    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.ticketRequests).toHaveLength(3);
    expect(error.message).toBe(
      "Zendesk refused the access token (401). Check that the OAuth client's agent is active and keeps its role.",
    );
  });

  it('throws on a 401 with a fresh token, without a retry', async () => {
    zendesk.script('tickets', { status: 401 });
    await failure(handoff()(report));
    expect(zendesk.tokenRequests).toHaveLength(1);
    expect(zendesk.ticketRequests).toHaveLength(1);
  });

  it('throws on wrong credentials', async () => {
    const error = await failure(handoff({ clientSecret: 'wrong' })(report));
    expect(zendesk.tokenRequests).toHaveLength(1);
    expect(error.message).toBe(
      'Zendesk refused the OAuth client (401 invalid_client). Check clientId and clientSecret.',
    );
  });

  it('throws on a scope the admin did not allow', async () => {
    server.use(
      ...fakeZendesk({
        subdomain: 'acme',
        clientId: 'askdare_client',
        clientSecret: SECRET,
        allowedScopes: ['tickets:read'],
      }).handlers,
    );
    const error = await failure(handoff()(report));
    expect(error.message).toBe(
      'Zendesk refused the scope tickets:write (400 invalid_scope). Allow it on the OAuth client.',
    );
  });

  it.each<[number, unknown, string]>([
    [404, undefined, 'Zendesk answered 404 to the token request. Check subdomain.'],
    [
      400,
      { error: 'unsupported_grant_type' },
      `Zendesk refused the token request (400 unsupported_grant_type). ${GENERIC_TOKEN_HINT}`,
    ],
    [403, undefined, `Zendesk refused the token request (403). ${GENERIC_TOKEN_HINT}`],
  ])('throws on a token %i without a retry', async (status, body, message) => {
    zendesk.script('token', { status, body });
    const error = await failure(handoff()(report));
    expect(zendesk.tokenRequests).toHaveLength(1);
    expect(error.message).toBe(message);
  });
});

describe('idempotency', () => {
  it('sends the report id as Idempotency-Key and identical bodies on the retry', async () => {
    zendesk.script('tickets', { status: 503 });
    await handoff({ groupId: 123 })(report);

    const [first, second] = zendesk.ticketRequests;
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(first?.headers.get('idempotency-key')).toBe('hof_1');
    expect(second?.headers.get('idempotency-key')).toBe('hof_1');
    expect(second?.body).toBe(first?.body);
    expect(json(first?.body ?? '')['ticket']).toMatchObject({
      external_id: 'hof_1',
      comment: { public: false },
      tags: ['askdare', 'complaint'],
      group_id: 123,
    });
  });

  it('leaves one ticket for two deliveries of one report', async () => {
    const send = handoff();
    await send(report);
    await send(report);

    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('throws on 400 IdempotentRequestError', async () => {
    const send = handoff();
    await send(report);
    const error = await failure(send({ ...report, createdAt: report.createdAt + 1000 }));

    expect(zendesk.tickets).toHaveLength(1);
    expect(error.message).toBe(
      "Zendesk refused the ticket (400 IdempotentRequestError): it saw this handoff's ID before, with a different ticket.",
    );
  });
});

describe('failures', () => {
  it('takes any 2xx as the ticket', async () => {
    zendesk.script('tickets', { status: 200 });
    await handoff()(report);
    expect(zendesk.ticketRequests).toHaveLength(1);
  });

  it.each<[number, unknown, string]>([
    [
      403,
      { error: 'Forbidden' },
      "Zendesk refused the ticket (403 Forbidden). Check that the OAuth client allows tickets:write and that its agent's role can create tickets.",
    ],
    [404, undefined, 'Zendesk answered 404 to the ticket. Check subdomain.'],
    [409, undefined, 'Zendesk refused the ticket (409).'],
  ])('throws on a %i without a retry', async (status, body, message) => {
    zendesk.script('tickets', { status, body });
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe(message);
  });

  it('names groupId in a 422 when it is set', async () => {
    const error = await failure(handoff({ groupId: 999 })(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe(
      "Zendesk refused the ticket (422 RecordInvalid). Check groupId, the ticket's fields and the account's state.",
    );
  });

  it('points a 422 at the fields and the account without groupId', async () => {
    // A trial Zendesk locked after sign-up answers every ticket like this.
    zendesk.script('tickets', {
      status: 422,
      body: {
        error: 'RecordInvalid',
        description: 'Record validation errors',
        details: {
          base: [
            { description: 'ticket cannot be created/updated; this Zendesk account has expired' },
          ],
        },
      },
    });
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe(
      "Zendesk refused the ticket (422 RecordInvalid). Check the ticket's fields and the account's state.",
    );
  });

  it.each([
    ['visitor text', VISITOR_TEXT],
    ['a code of 65 letters', 'a'.repeat(65)],
    ['an object', { title: 'Invalid', message: VISITOR_TEXT }],
  ])('quotes no error field that holds %s', async (_, code) => {
    zendesk.script('tickets', { status: 400, body: { error: code } });
    const error = await failure(handoff()(report));
    expect(error.message).toBe('Zendesk refused the ticket (400).');
  });

  it('quotes a code of up to 64 letters', async () => {
    zendesk.script('tickets', { status: 400, body: { error: 'a'.repeat(64) } });
    const error = await failure(handoff()(report));
    expect(error.message).toBe(`Zendesk refused the ticket (400 ${'a'.repeat(64)}).`);
  });

  it.each([300, 307, 308])('does not follow a %i', async (status) => {
    zendesk.script('tickets', { status, headers: { location: 'https://example.com/' } });
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe(
      `Zendesk answered the ticket with a redirect (${status}), which is not followed.`,
    );
  });

  it('retries a 5xx once', async () => {
    zendesk.script('tickets', { status: 502 });
    await handoff()(report);
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('throws on two 5xx', async () => {
    zendesk.script('tickets', { status: 500 }, { status: 503 });
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(error.message).toBe('Zendesk answered 503 to the ticket.');
  });

  it('retries a failed exchange once', async () => {
    zendesk.script('token', { status: 500 });
    await handoff()(report);
    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('allows one retry per handoff across the exchange and the ticket', async () => {
    zendesk.script('token', 'network');
    zendesk.script('tickets', { status: 503 });
    const error = await failure(handoff()(report));
    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe('Zendesk answered 503 to the ticket.');
  });

  it('retries a network error once and throws on the second', async () => {
    zendesk.script('tickets', 'network', 'network');
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(error.message).toBe('Zendesk could not be reached for the ticket.');
  });

  it('times out a hanging request and retries it once', async () => {
    zendesk.script('tickets', 'hang', 'hang');
    const startedAt = performance.now();
    const error = await failure(handoff()(report));

    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(error.message).toBe('Zendesk did not answer the ticket within 200 ms.');
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('succeeds when the retry of a timed-out request answers', async () => {
    zendesk.script('tickets', 'hang');
    await handoff()(report);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it.each<[string, ScriptedAnswer]>([
    ['a 5xx', { status: 503 }],
    ['a network error', 'network'],
    ['a 429 without Retry-After', { status: 429 }],
    [
      'a 429 with a date as Retry-After',
      { status: 429, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } },
    ],
    [
      'a 429 with an implausible Retry-After',
      { status: 429, headers: { 'retry-after': '9999999' } },
    ],
  ])('waits the short delay after %s, then retries', async (_, answer) => {
    zendesk.script('tickets', answer);
    const startedAt = performance.now();
    await createZendeskHandoff(options, { ...FAST, retryDelayMs: 150 })(report);

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(140);
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('waits Retry-After after a 429 within the budget', async () => {
    zendesk.script('tickets', { status: 429, headers: { 'retry-after': '1' } });
    const startedAt = performance.now();
    await createZendeskHandoff(options, { ...FAST, budgetMs: 2500 })(report);

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(990);
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('throws at once on a 429 whose wait does not fit the budget', async () => {
    zendesk.script('tickets', { status: 429, headers: { 'retry-after': '60' } });
    const startedAt = performance.now();
    const error = await failure(handoff()(report));

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe('Zendesk limited the ticket (429).');
  });

  it('skips the retry when it would not fit the budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    zendesk.script('tickets', slow(FAST.budgetMs - FAST.minRetryMs));
    await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
  });

  it('cuts the timeout of the retry to what is left of the budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    zendesk.script('tickets', slow(2500), 'hang');
    const startedAt = performance.now();
    const timings = { budgetMs: 3000, timeoutMs: 2000, retryDelayMs: 20, minRetryMs: 100 };
    const error = await failure(createZendeskHandoff(options, timings)(report));

    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(error.message).toBe('Zendesk did not answer the ticket within 500 ms.');
    expect(performance.now() - startedAt).toBeLessThan(1500);
  });

  it('throws without a ticket request when the exchange used up the budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    zendesk.script(
      'token',
      slow(FAST.budgetMs, () => HttpResponse.json({ access_token: 'late', expires_in: 1800 })),
    );
    const error = await failure(handoff()(report));

    expect(error.message).toBe('Zendesk did not take the handoff within 1500 ms.');
    expect(zendesk.ticketRequests).toHaveLength(0);
  });

  it('gives each request four seconds at the default timings', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await zendeskHandoff(options)(report);
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([4000, 4000]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('keeps the default timings within core ten seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 7.6 s in, a 500 ms wait and the 1 s minimum would end past 9 s.
    zendesk.script('tickets', slow(7600));
    await failure(zendeskHandoff(options)(report));
    expect(zendesk.ticketRequests).toHaveLength(1);

    // 7.4 s in, they fit.
    zendesk.script('tickets', slow(7400), slow(7400));
    await failure(zendeskHandoff(options)(report));
    expect(zendesk.ticketRequests).toHaveLength(3);
  });
});

describe("Zendesk's answers", () => {
  /** A body that records whether anything read it, or cancelled it. */
  function watchedBody(): {
    readonly stream: ReadableStream<Uint8Array>;
    readonly seen: { read: boolean; cancelled: boolean };
  } {
    const seen = { read: false, cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          seen.read = true;
          controller.enqueue(new TextEncoder().encode('{"ticket":{"id":1}}'));
          controller.close();
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, seen };
  }

  /**
   * Replaces `fetch`: the token endpoint issues a token, and the ticket endpoint answers these
   * statuses in order, each with a watched body. MSW reads a mocked body itself, so it can't show
   * whether the transport read or cancelled one.
   */
  function stubTickets(...statuses: number[]): { read: boolean; cancelled: boolean }[] {
    const bodies = statuses.map(() => watchedBody());
    let next = 0;
    vi.stubGlobal('fetch', async (input: string | URL | Request): Promise<Response> => {
      if (String(input).endsWith('/oauth/tokens')) {
        return Response.json({ access_token: 'stub', expires_in: 1800 });
      }
      const index = next++;
      const body = bodies[index];
      const status = statuses[index];
      if (!body || status === undefined) throw new TypeError('fetch failed');
      return new Response(body.stream, { status, headers: { location: 'https://example.com/' } });
    });
    return bodies.map(({ seen }) => seen);
  }

  it('cancels the ticket in a 2xx unread', async () => {
    const seen = stubTickets(201);
    await handoff()(report);
    expect(seen).toEqual([{ read: false, cancelled: true }]);
  });

  it.each([503, 429])('cancels a %i unread before the retry', async (status) => {
    const seen = stubTickets(status, 201);
    await handoff()(report);
    expect(seen).toEqual([
      { read: false, cancelled: true },
      { read: false, cancelled: true },
    ]);
  });

  it('cancels a redirect unread', async () => {
    const seen = stubTickets(307);
    await failure(handoff()(report));
    expect(seen).toEqual([{ read: false, cancelled: true }]);
  });
});

describe('no leaks', () => {
  it('keeps the secret, the token, the visitor text and the email out of errors and logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    try {
      const send = handoff();
      await send({ ...report, id: 'warm' });
      const errors: Error[] = [];
      for (const answers of [
        [{ status: 400, body: { error: 'IdempotentRequestError', description: VISITOR_TEXT } }],
        [{ status: 403, body: { error: 'Forbidden', details: 'anna@example.com' } }],
        [{ status: 422, body: { error: 'RecordInvalid', details: { email: 'anna@example.com' } } }],
        [
          { status: 500, body: { error: VISITOR_TEXT } },
          { status: 500, body: { error: VISITOR_TEXT } },
        ],
        [{ status: 401 }, { status: 401 }],
      ] as const) {
        zendesk.script('tickets', ...answers);
        errors.push(await failure(send(report)));
      }
      zendesk.script('token', { status: 401, body: { error: 'invalid_client', secret: SECRET } });
      errors.push(await failure(createZendeskHandoff(options, FAST)(report)));

      const seen = JSON.stringify([
        errors.map((error) => [error.message, String(error.stack), String(error.cause)]),
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(seen).not.toContain(SECRET);
      for (const token of zendesk.issued) expect(seen).not.toContain(token);
      expect(seen).not.toContain('12345');
      expect(seen).not.toContain('anna@example.com');
      expect(seen).not.toContain('Anna');
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('the Zendesk checks of askdare doctor', () => {
  it('confirms the client with a new token, and creates no ticket', async () => {
    const transport = handoff();
    await transport(report);
    expect(await transport.diagnose()).toEqual([
      {
        status: 'ok',
        title: `Zendesk gives the OAuth client a token with the scope ${ZENDESK_SCOPE}.`,
      },
    ]);
    expect(zendesk.tokenRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('fails for refused credentials, without quoting them', async () => {
    const checks = await handoff({ clientSecret: 'zd-wrong-secret' }).diagnose();
    expect(checks).toEqual([
      { status: 'fail', title: expect.stringContaining('Check clientId and clientSecret') },
    ]);
    expect(JSON.stringify(checks)).not.toContain('zd-wrong-secret');
  });

  it('only warns when Zendesk has trouble', async () => {
    zendesk.script('token', { status: 503 });
    expect(await handoff().diagnose()).toEqual([{ status: 'warn', title: expect.any(String) }]);
  });
});
