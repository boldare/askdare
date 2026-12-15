import type { ChatHandoffReport } from '@boldare/askdare/next';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HubSpotHandoffError } from './error';
import {
  CONTACTS_UPSERT_URL,
  FAKE_CORRELATION_ID,
  type FakeHubSpot,
  fakeHubSpot,
  TICKETS_URL,
} from './fake-hubspot';
import { type HubSpotHandoffOptions, hubspotHandoff } from './handoff';

const TOKEN = 'test-service-key-for-the-fake';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());

function setup(
  options: Partial<HubSpotHandoffOptions> = {},
  fake: { handoffIdProperty?: boolean } = {},
): FakeHubSpot & { send: (report: ChatHandoffReport) => Promise<void> } {
  const hubspot = fakeHubSpot({ token: TOKEN, ...fake });
  server.use(...hubspot.handlers);
  return Object.assign(hubspot, { send: hubspotHandoff({ token: TOKEN, ...options }) });
}

const REPORT: ChatHandoffReport = {
  id: 'hf_0123456789abcdef',
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: Date.UTC(2026, 11, 14, 9, 30),
  trigger: 'visitor',
  reason: 'visitor_asked',
  visitor: 'v_pseudonym',
  conversationId: 'conv_123',
  available: true,
  contact: { name: 'Ada Visitor', email: 'ada@example.com', consent: true },
};

function ticketBody(hubspot: FakeHubSpot, index = 0): Record<string, unknown> {
  const tickets = hubspot.requests.filter((request) => request.path.endsWith('/tickets'));
  return tickets[index]?.body as Record<string, unknown>;
}

function ticketProperties(hubspot: FakeHubSpot, index = 0): Record<string, string> {
  return ticketBody(hubspot, index)['properties'] as Record<string, string>;
}

const content = (hubspot: FakeHubSpot): string => ticketProperties(hubspot)['content'] ?? '';

async function failure(promise: Promise<unknown>): Promise<HubSpotHandoffError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(HubSpotHandoffError);
  const { message } = error as HubSpotHandoffError;
  expect(message).not.toContain(TOKEN);
  return error as HubSpotHandoffError;
}

describe('hubspotHandoff', () => {
  it('upserts the contact by email only, then creates the ticket associated with it', async () => {
    const hubspot = setup();
    await hubspot.send(REPORT);

    expect(hubspot.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /crm/objects/2026-09/contacts/batch/upsert',
      'POST /crm/objects/2026-09/tickets',
    ]);
    for (const request of hubspot.requests) {
      expect(request.headers).toMatchObject({
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json',
      });
    }
    expect(hubspot.requests[0]?.body).toEqual({
      inputs: [
        { idProperty: 'email', id: 'ada@example.com', properties: { email: 'ada@example.com' } },
      ],
    });
    const contactId = hubspot.contacts.get('ada@example.com');
    expect(contactId).toBeDefined();
    expect(ticketBody(hubspot)).toEqual({
      properties: {
        subject: 'Handoff request from support: the visitor asked for a person',
        content: expect.any(String),
        hs_pipeline_stage: '1',
        askdare_handoff_id: REPORT.id,
      },
      associations: [
        {
          to: { id: contactId },
          types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 16 }],
        },
      ],
    });
    expect(hubspot.tickets.size).toBe(1);
  });

  it('sends the pipeline, the stage and the owner when they are set', async () => {
    const hubspot = setup({ pipeline: 'support-pipeline', stage: '4821', owner: '987654' });
    await hubspot.send(REPORT);
    expect(ticketProperties(hubspot)).toMatchObject({
      hs_pipeline: 'support-pipeline',
      hs_pipeline_stage: '4821',
      hubspot_owner_id: '987654',
    });
  });

  it("takes the contact's email over the identity's", async () => {
    const hubspot = setup();
    await hubspot.send({
      ...REPORT,
      identity: { id: 'u_1', email: 'user@example.com', claims: {} },
    });
    expect(hubspot.contacts.has('ada@example.com')).toBe(true);
    expect(hubspot.contacts.has('user@example.com')).toBe(false);
  });

  it("uses the identity's email when the contact has none", async () => {
    const hubspot = setup();
    await hubspot.send({
      ...REPORT,
      contact: undefined,
      identity: { id: 'u_1', email: ' user@example.com ', claims: {} },
    });
    expect(hubspot.requests[0]?.body).toMatchObject({
      inputs: [{ id: 'user@example.com', properties: { email: 'user@example.com' } }],
    });
    expect(content(hubspot)).toMatch(
      /Answer the visitor by email from this ticket, at user@example\.com\.$/,
    );
  });

  it.each([
    ['no email', { contact: { name: 'Ada' } }],
    ['a malformed email', { contact: { email: 'ada@example' } }],
  ])('sends no upsert and no association with %s', async (_, change) => {
    const hubspot = setup();
    await hubspot.send({ ...REPORT, ...change });
    expect(hubspot.requests.map(({ path }) => path)).toEqual(['/crm/objects/2026-09/tickets']);
    expect(ticketBody(hubspot)).not.toHaveProperty('associations');
    expect(content(hubspot).endsWith('\nThe visitor left no email address.')).toBe(true);
  });

  it('creates one ticket for the same report sent twice', async () => {
    const hubspot = setup();
    await hubspot.send(REPORT);
    await hubspot.send(REPORT);
    expect(hubspot.requests.filter(({ path }) => path.endsWith('/tickets'))).toHaveLength(2);
    expect(hubspot.tickets.size).toBe(1);
  });

  it.each(['conflict-property', 'conflict-exists'] as const)(
    'takes a 409 (%s) as the same handoff',
    async (answer) => {
      const hubspot = setup();
      hubspot.queue('ticket', answer);
      await expect(hubspot.send(REPORT)).resolves.toBeUndefined();
    },
  );

  it('throws when the ticket property does not exist, not taking it as a duplicate', async () => {
    const hubspot = setup({}, { handoffIdProperty: false });
    const error = await failure(hubspot.send(REPORT));
    expect(error.message).toBe(
      'The ticket property askdare_handoff_id does not exist in HubSpot. Create it as the README says.',
    );
  });

  describe('content', () => {
    it('has no summary and no conversation without them', async () => {
      const hubspot = setup();
      await hubspot.send(REPORT);
      expect(content(hubspot)).toBe(
        [
          'A visitor asked to talk to a person.',
          '',
          'Bot: support',
          'Reason: the visitor asked for a person',
          'Requested by: the visitor (button)',
          'Language: en',
          'Time: 2026-12-14T09:30:00.000Z',
          `Handoff ID: ${REPORT.id}`,
          'Conversation ID: conv_123',
          'Visitor: v_pseudonym',
          '',
          'Contact details:',
          '  name: Ada Visitor',
          '  email: ada@example.com',
          '  consent: yes',
          '',
          'Answer the visitor by email from this ticket, at ada@example.com.',
        ].join('\n'),
      );
    });

    it('has the summary', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, trigger: 'model', summary: 'Wants a refund for order 42.' });
      expect(content(hubspot)).toContain('Requested by: the bot');
      expect(content(hubspot)).toContain('\nSummary from the bot:\nWants a refund for order 42.\n');
      expect(content(hubspot)).not.toContain('Conversation:');
    });

    it('has each message in order, with its role', async () => {
      const hubspot = setup();
      await hubspot.send({
        ...REPORT,
        summary: 'Refund.',
        transcript: [
          { role: 'user', text: 'Where is my refund?' },
          { role: 'assistant', text: 'I will ask a person.' },
          { role: 'user', text: 'Thanks.' },
        ],
      });
      expect(content(hubspot)).toContain(
        '\nConversation:\n\nVisitor:\nWhere is my refund?\n\nBot:\nI will ask a person.\n\nVisitor:\nThanks.\n\n',
      );
    });

    it('starts with the message line when nobody was available', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, available: false });
      expect(content(hubspot).split('\n')[0]).toBe(
        'A visitor left a message while nobody was available.',
      );
    });

    it('names the signed-in user', async () => {
      const hubspot = setup();
      await hubspot.send({
        ...REPORT,
        identity: { id: 'u_1', name: 'Ada', email: 'a@example.com', claims: {} },
      });
      expect(content(hubspot)).toContain(
        '\nSigned-in user:\n  ID: u_1\n  Name: Ada\n  Email: a@example.com\n',
      );
    });

    it('keeps a line break out of the subject', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, bot: 'support\r\nBcc: x' });
      expect(ticketProperties(hubspot)['subject']).toBe(
        'Handoff request from support Bcc: x: the visitor asked for a person',
      );
    });

    it('drops the oldest messages to stay within 60,000 characters', async () => {
      const hubspot = setup();
      const transcript = Array.from({ length: 35 }, (_, index) => ({
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        text: `message ${String(index).padStart(2, '0')} ${'x'.repeat(1990)}`,
      }));
      await hubspot.send({ ...REPORT, transcript });
      const text = content(hubspot);
      expect(text.length).toBeLessThanOrEqual(60_000);
      expect(text).toContain('\nConversation:\n(Older messages were cut.)\n');
      expect(text).toContain('message 34 ');
      expect(text).not.toContain('message 00 ');
      expect(text.endsWith('at ada@example.com.')).toBe(true);
    });

    it('cuts one long text at the limit without splitting a surrogate pair', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, summary: '😀'.repeat(40_000) });
      const text = content(hubspot);
      expect(text.length).toBeLessThanOrEqual(60_000);
      expect(text.length).toBeGreaterThan(59_990);
      expect(text.endsWith('😀')).toBe(true);
    });
  });

  describe('retries', () => {
    it('retries a 429 once', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'rate-limited');
      await hubspot.send(REPORT);
      expect(hubspot.requests.filter(({ path }) => path.endsWith('/tickets'))).toHaveLength(2);
      expect(hubspot.tickets.size).toBe(1);
    });

    it('throws after a second 429', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'rate-limited', 'rate-limited');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 429 (ticket), category RATE_LIMITS, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(hubspot.requests.filter(({ path }) => path.endsWith('/tickets'))).toHaveLength(2);
    });

    it('does not retry a 429 when less than two seconds of the budget are left', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      let requests = 0;
      server.use(
        http.post(TICKETS_URL, () => {
          requests += 1;
          vi.setSystemTime(Date.now() + 7100);
          return HttpResponse.json({ status: 'error', category: 'RATE_LIMITS' }, { status: 429 });
        }),
      );
      await failure(hubspotHandoff({ token: TOKEN })({ ...REPORT, contact: undefined }));
      expect(requests).toBe(1);
    });

    it('sends no ticket when less than a second of the budget is left', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const hubspot = setup();
      server.use(
        http.post(CONTACTS_UPSERT_URL, () => {
          vi.setSystemTime(Date.now() + 8100);
          return HttpResponse.json({ status: 'COMPLETE', results: [{ id: '7' }] });
        }),
      );
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        "Too little of the handoff's time was left to call HubSpot (ticket).",
      );
      expect(hubspot.requests).toHaveLength(0);
    });
  });

  describe('failures', () => {
    it('throws on a 500 after one request', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'server-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 500 (ticket), category INTERNAL_ERROR, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(hubspot.requests.filter(({ path }) => path.endsWith('/tickets'))).toHaveLength(1);
    });

    it('throws on a 401', async () => {
      const hubspot = setup();
      const error = await failure(hubspotHandoff({ token: 'test-service-key-wrong' })(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 401 (contact), category INVALID_AUTHENTICATION, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(error.message).not.toContain('test-service-key-wrong');
      expect(hubspot.requests).toHaveLength(1);
    });

    it('throws on a redirect without following it', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'redirect');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        'HubSpot answered with a redirect (302), which is not followed (ticket).',
      );
      expect(hubspot.requests).toHaveLength(2);
    });

    it('throws on a network error, with it as the cause', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'network-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot could not be reached (ticket).');
      expect(error.cause).toBeInstanceOf(Error);
      expect(hubspot.requests).toHaveLength(2);
    });

    it('throws when HubSpot does not answer', async () => {
      const hubspot = setup();
      hubspot.queue('contact', 'no-answer');
      const startedAt = Date.now();
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot did not answer within 4000 ms (contact).');
      expect(Date.now() - startedAt).toBeLessThan(6000);
      expect(hubspot.requests).toHaveLength(1);
    }, 10_000);

    it('sends no ticket when the upsert fails', async () => {
      const hubspot = setup();
      hubspot.queue('contact', 'server-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toMatch(/^HubSpot answered 500 \(contact\)/);
      expect(hubspot.requests.map(({ path }) => path)).toEqual([
        '/crm/objects/2026-09/contacts/batch/upsert',
      ]);
    });

    it('throws when the upsert answers without a contact', async () => {
      const hubspot = setup();
      server.use(
        http.post(CONTACTS_UPSERT_URL, () =>
          HttpResponse.json({ status: 'COMPLETE', errors: [{ status: 'error' }] }, { status: 207 }),
        ),
      );
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot answered 207 without a contact ID (contact).');
      expect(hubspot.requests).toHaveLength(0);
    });

    it('keeps the token and the visitor text HubSpot quotes out of the message', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'invalid-content');
      const secret = 'my card number is 4111 1111';
      const error = await failure(
        hubspot.send({ ...REPORT, transcript: [{ role: 'user', text: secret }] }),
      );
      expect(error.message).toBe(
        `HubSpot answered 400 (ticket), category VALIDATION_ERROR, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(error.message).not.toContain(secret);
      expect(error.message).not.toContain('ada@example.com');
    });

    it('leaves out a category or correlation ID that does not look like one', async () => {
      setup();
      server.use(
        http.post(CONTACTS_UPSERT_URL, () =>
          HttpResponse.json(
            { status: 'error', category: 'ada@example.com', correlationId: 'not a uuid' },
            { status: 403 },
          ),
        ),
      );
      const error = await failure(hubspotHandoff({ token: TOKEN })(REPORT));
      expect(error.message).toBe('HubSpot answered 403 (contact).');
    });
  });

  describe('construction', () => {
    it.each([
      ['an empty token', { token: '   ' }],
      ['a token with an inner space', { token: `${TOKEN} x` }],
      ['a token with a control character', { token: `${TOKEN}\u0000` }],
      ['pipeline without stage', { token: TOKEN, pipeline: '0' }],
      ['a non-numeric owner', { token: TOKEN, owner: 'ada' }],
      ['a stage with a slash', { token: TOKEN, stage: '1/2' }],
    ])('refuses %s', (_, options) => {
      let error: unknown;
      try {
        hubspotHandoff(options);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(TypeError);
      const { message } = error as TypeError;
      expect(message).toMatch(/^\[askdare\] hubspotHandoff: /);
      expect(message).not.toContain(TOKEN);
    });

    it('trims the token', async () => {
      const hubspot = setup({ token: `  ${TOKEN}\n` });
      await hubspot.send(REPORT);
      expect(hubspot.requests[0]?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    });
  });
});
