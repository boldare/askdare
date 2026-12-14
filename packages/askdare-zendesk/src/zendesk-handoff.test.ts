import type { ChatHandoffReport } from '@boldare/askdare/next';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeZendesk, fakeZendesk } from './fake-zendesk';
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
    ['a zero groupId', { groupId: 0 }, /`groupId` must be a positive whole number/],
    ['a fractional groupId', { groupId: 1.5 }, /`groupId` must be/],
    ['an unsafe groupId', { groupId: 2 ** 60 }, /`groupId` must be/],
    ['an empty tag', { tags: [''] }, /`tags` must be a list of non-empty tags/],
    ['a tag with a space', { tags: ['live chat'] }, /`tags` must be/],
    ['a tag with a comma', { tags: ['a,b'] }, /`tags` must be/],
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

  it('accepts a mixed-case subdomain, empty tags and makes no request', async () => {
    const send = zendeskHandoff({ ...options, subdomain: 'ACME', tags: [], groupId: 123 });
    expect(zendesk.tokenRequests).toHaveLength(0);
    await send(report);
    expect(zendesk.tickets[0]?.fields['tags']).toEqual(['complaint']);
  });
});

describe('the token', () => {
  it('exchanges the client credentials as JSON and sends the token as Bearer', async () => {
    await handoff()(report);

    expect(zendesk.tokenRequests).toHaveLength(1);
    const exchange = zendesk.tokenRequests[0];
    expect(exchange?.headers.get('content-type')).toBe('application/json');
    expect(json(exchange?.body ?? '')).toEqual({
      grant_type: 'client_credentials',
      client_id: 'askdare_client',
      client_secret: SECRET,
      scope: ZENDESK_SCOPE,
      expires_in: 1800,
    });
    expect(ZENDESK_SCOPE).toBe('tickets:write');
    expect(zendesk.ticketRequests[0]?.headers.get('authorization')).toBe(
      `Bearer ${zendesk.issued[0]}`,
    );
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

  it('assumes 30 minutes when the answer has no expires_in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const send = handoff();
    zendesk.script('token', { status: 200, body: { access_token: 'given', token_type: 'bearer' } });
    zendesk.script('tickets', { status: 201 }, { status: 201 }, { status: 201 });
    await send(report);
    vi.setSystemTime(Date.now() + 1700_000);
    await send({ ...report, id: 'hof_2' });
    expect(zendesk.tokenRequests).toHaveLength(1);
    vi.setSystemTime(Date.now() + 100_000);
    await send({ ...report, id: 'hof_3' });
    expect(zendesk.tokenRequests).toHaveLength(2);
  });

  it.each([
    ['no token', { token_type: 'bearer' }],
    ['an empty token', { access_token: '' }],
    ['a zero lifetime', { access_token: 'given', expires_in: 0 }],
    ['a lifetime as text', { access_token: 'given', expires_in: '1800' }],
  ])('fails on an answer with %s', async (_, body) => {
    zendesk.script('token', { status: 200, body });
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

  it('throws on a 422 for an unknown group', async () => {
    const error = await failure(handoff({ groupId: 999 })(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe('Zendesk refused the ticket (422 RecordInvalid). Check groupId.');
  });

  it('quotes no error field that is not a plain code', async () => {
    zendesk.script('tickets', { status: 400, body: { error: VISITOR_TEXT } });
    const error = await failure(handoff()(report));
    expect(error.message).toBe('Zendesk refused the ticket (400).');
  });

  it('does not follow redirects', async () => {
    zendesk.script('tickets', { status: 307, headers: { location: 'https://example.com/' } });
    const error = await failure(handoff()(report));
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe(
      'Zendesk answered the ticket with a redirect (307), which is not followed.',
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
    const startedAt = Date.now();
    const error = await failure(handoff()(report));

    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(error.message).toBe('Zendesk did not answer the ticket within 200 ms.');
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('succeeds when the retry of a timed-out request answers', async () => {
    zendesk.script('tickets', 'hang');
    await handoff()(report);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('waits Retry-After after a 429 within the budget', async () => {
    zendesk.script('tickets', { status: 429, headers: { 'retry-after': '1' } });
    const startedAt = Date.now();
    await createZendeskHandoff(options, { ...FAST, budgetMs: 2500 })(report);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1000);
    expect(zendesk.ticketRequests).toHaveLength(2);
    expect(zendesk.tickets).toHaveLength(1);
  });

  it('retries a 429 without Retry-After after the short wait', async () => {
    zendesk.script('tickets', { status: 429 });
    await handoff()(report);
    expect(zendesk.ticketRequests).toHaveLength(2);
  });

  it('throws at once on a 429 whose wait does not fit the budget', async () => {
    zendesk.script('tickets', { status: 429, headers: { 'retry-after': '60' } });
    const startedAt = Date.now();
    const error = await failure(handoff()(report));

    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(zendesk.ticketRequests).toHaveLength(1);
    expect(error.message).toBe('Zendesk limited the ticket (429).');
  });

  /** A ticket endpoint that answers 503 after moving the clock, as a slow Zendesk would. */
  function slowTickets(ms: number): { count: number } {
    const calls = { count: 0 };
    server.use(
      http.post('https://acme.zendesk.com/api/v2/tickets', () => {
        calls.count++;
        vi.setSystemTime(Date.now() + ms);
        return new HttpResponse(null, { status: 503 });
      }),
    );
    return calls;
  }

  it('skips the retry when it would not fit the budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const calls = slowTickets(FAST.budgetMs - FAST.minRetryMs);
    await failure(handoff()(report));
    expect(calls.count).toBe(1);
  });

  it('keeps the default timings within core ten seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 7.6 s in, a 500 ms wait and the 1 s minimum would end past 9 s.
    const late = slowTickets(7600);
    await failure(zendeskHandoff(options)(report));
    expect(late.count).toBe(1);

    server.resetHandlers(...zendesk.handlers);
    // 7.4 s in, they fit.
    const inTime = slowTickets(7400);
    await failure(zendeskHandoff(options)(report));
    expect(inTime.count).toBe(2);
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
