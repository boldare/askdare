import type { ChatHandoffReport } from '@boldare/askdare/next';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HubSpotHandoffError } from './error';
import {
  CONTACTS_UPSERT_URL,
  FAKE_CORRELATION_ID,
  type FakeHubSpot,
  type FakeHubSpotRequest,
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
  fake: { handoffIdProperty?: boolean; legalBasisRequired?: boolean } = {},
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
  contact: { name: 'Ada Visitor', email: 'ada@example.com', consent: true, newsletter: false },
};

const ticketRequests = (hubspot: FakeHubSpot): FakeHubSpotRequest[] =>
  hubspot.requests.filter(({ path }) => path.endsWith('/tickets'));

function ticketBody(hubspot: FakeHubSpot, index = 0): Record<string, unknown> {
  return ticketRequests(hubspot)[index]?.body as Record<string, unknown>;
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

/** Under fake `Date` the clock stands still, so after this exactly `ms` of the 9 s budget remain. */
const leaveBudget = (ms: number): void => {
  vi.setSystemTime(Date.now() + 9000 - ms);
};

const upsertLeaving = (ms: number) =>
  http.post(CONTACTS_UPSERT_URL, () => {
    leaveBudget(ms);
    return HttpResponse.json({ status: 'COMPLETE', results: [{ id: '7' }] });
  });

const encoder = new TextEncoder();

/**
 * An answer whose body sends its first bytes, then waits until it is cancelled or, with
 * `cutAfterMs`, breaks off. The declared length keeps the client waiting for the rest. Without
 * it, undici fails an assertion when it aborts such a body over msw's socket.
 */
function partialAnswer(
  status: number,
  options: {
    readonly onCancel?: () => void;
    readonly cutAfterMs?: number;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"status":'));
      if (options.cutAfterMs !== undefined) {
        setTimeout(() => controller.error(new Error('connection reset')), options.cutAfterMs);
      }
    },
    cancel() {
      options.onCancel?.();
    },
  });
  return new HttpResponse(body, {
    status,
    headers: { 'content-length': '1000', ...options.headers },
  });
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
        hs_pipeline: '0',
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

  it("sends HubSpot's original pipeline with a stage set alone", async () => {
    const hubspot = setup({ stage: '3' });
    await hubspot.send(REPORT);
    expect(ticketProperties(hubspot)).toMatchObject({ hs_pipeline: '0', hs_pipeline_stage: '3' });
  });

  describe('accounts that require a legal basis for new contacts', () => {
    const LEGAL_BASIS = 'Legitimate interest – prospect/lead';
    const upserts = (hubspot: FakeHubSpot): unknown[] =>
      hubspot.requests.filter(({ path }) => path.endsWith('/upsert')).map(({ body }) => body);

    it('creates the ticket without a contact when no legal basis is set', async () => {
      const hubspot = setup({}, { legalBasisRequired: true });
      await expect(hubspot.send(REPORT)).resolves.toBeUndefined();
      expect(upserts(hubspot)).toHaveLength(1);
      expect(hubspot.contacts.size).toBe(0);
      expect(ticketBody(hubspot)).not.toHaveProperty('associations');
      expect(content(hubspot)).toMatch(
        /Answer the visitor by email from this ticket, at ada@example\.com\.$/,
      );
      expect(hubspot.tickets.size).toBe(1);
    });

    it('creates the contact with the legal basis only after HubSpot asked for it', async () => {
      const hubspot = setup({ legalBasis: LEGAL_BASIS }, { legalBasisRequired: true });
      await hubspot.send(REPORT);
      expect(upserts(hubspot)).toEqual([
        {
          inputs: [
            {
              idProperty: 'email',
              id: 'ada@example.com',
              properties: { email: 'ada@example.com' },
            },
          ],
        },
        {
          inputs: [
            {
              idProperty: 'email',
              id: 'ada@example.com',
              properties: { email: 'ada@example.com', hs_legal_basis: LEGAL_BASIS },
            },
          ],
        },
      ]);
      const contactId = hubspot.contacts.get('ada@example.com');
      expect(contactId).toBeDefined();
      expect(ticketBody(hubspot)['associations']).toEqual([
        {
          to: { id: contactId },
          types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 16 }],
        },
      ]);
    });

    it('never sends the legal basis for an existing contact', async () => {
      const hubspot = setup({ legalBasis: LEGAL_BASIS }, { legalBasisRequired: true });
      hubspot.contacts.set('ada@example.com', '42');
      await hubspot.send(REPORT);
      expect(upserts(hubspot)).toHaveLength(1);
      expect(JSON.stringify(upserts(hubspot))).not.toContain('hs_legal_basis');
      expect(ticketBody(hubspot)['associations']).toMatchObject([{ to: { id: '42' } }]);
    });

    it('never sends the legal basis to an account that does not ask for it', async () => {
      const hubspot = setup({ legalBasis: LEGAL_BASIS });
      await hubspot.send(REPORT);
      expect(upserts(hubspot)).toHaveLength(1);
      expect(JSON.stringify(upserts(hubspot))).not.toContain('hs_legal_basis');
    });

    it('throws when the upsert with the legal basis fails, and sends no ticket', async () => {
      const hubspot = setup({ legalBasis: LEGAL_BASIS }, { legalBasisRequired: true });
      server.use(
        http.post(CONTACTS_UPSERT_URL, async ({ request }) => {
          const body = (await request.clone().json()) as {
            inputs: { properties: Record<string, string> }[];
          };
          if (body.inputs[0]?.properties['hs_legal_basis'] === undefined) return;
          return HttpResponse.json(
            { status: 'error', category: 'INTERNAL_ERROR', correlationId: FAKE_CORRELATION_ID },
            { status: 500 },
          );
        }),
      );
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 500 (contact), category INTERNAL_ERROR, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(ticketRequests(hubspot)).toHaveLength(0);
    });

    it('still throws on any other contact refusal without a legal basis set', async () => {
      const hubspot = setup();
      hubspot.queue('contact', 'server-error');
      await failure(hubspot.send(REPORT));
      expect(ticketRequests(hubspot)).toHaveLength(0);
    });

    it('throws on any other contact refusal with a legal basis set, and never sends it', async () => {
      const hubspot = setup({ legalBasis: LEGAL_BASIS }, { legalBasisRequired: true });
      hubspot.contacts.set('ada@example.com', '42');
      hubspot.queue('contact', 'server-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 500 (contact), category INTERNAL_ERROR, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(upserts(hubspot)).toHaveLength(1);
      expect(JSON.stringify(upserts(hubspot))).not.toContain('hs_legal_basis');
      expect(ticketRequests(hubspot)).toHaveLength(0);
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

  it.each([
    ['no contact', undefined],
    ['a contact email that is not text', { email: true }],
  ])("uses the identity's email with %s", async (_, contact) => {
    const hubspot = setup();
    await hubspot.send({
      ...REPORT,
      contact,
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
    ['no email', { name: 'Ada' }],
    ['an email without a dot in the domain', { email: 'ada@example' }],
    ['an email with a display name', { email: 'Ada <ada@example.com>' }],
    ['an email with a line break', { email: 'ada@example.com\nBcc: eve@example.com' }],
  ])('sends no upsert and no association with %s', async (_, contact) => {
    const hubspot = setup();
    await hubspot.send({ ...REPORT, contact });
    expect(hubspot.requests.map(({ path }) => path)).toEqual(['/crm/objects/2026-09/tickets']);
    expect(ticketBody(hubspot)).not.toHaveProperty('associations');
    expect(content(hubspot).endsWith('\nThe visitor left no email address.')).toBe(true);
  });

  it('creates one ticket for the same report sent twice', async () => {
    const hubspot = setup();
    await hubspot.send(REPORT);
    await hubspot.send(REPORT);
    expect(ticketRequests(hubspot)).toHaveLength(2);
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
          'Contact details (typed by the visitor, not verified):',
          '  name: Ada Visitor',
          '  email: ada@example.com',
          '  consent: yes',
          '  newsletter: no',
          '',
          'Answer the visitor by email from this ticket, at ada@example.com.',
        ].join('\n'),
      );
    });

    it('has the summary', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, trigger: 'model', summary: 'Wants a refund for order 42.' });
      expect(content(hubspot)).toContain('Requested by: the bot');
      expect(content(hubspot)).toContain(
        '\nSummary from the bot:\n> Wants a refund for order 42.\n',
      );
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
        '\nConversation:\n\nVisitor:\n> Where is my refund?\n\nBot:\n> I will ask a person.\n\nVisitor:\n> Thanks.\n\n',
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

    it('names a signed-in user with only an ID, and no contact details', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, contact: undefined, identity: { id: 'u_2', claims: {} } });
      expect(content(hubspot).split('\nVisitor: v_pseudonym\n')[1]).toBe(
        '\nSigned-in user:\n  ID: u_2\n\nThe visitor left no email address.',
      );
    });

    const textOf = async (fields: Partial<ChatHandoffReport>): Promise<string> => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, contact: undefined, ...fields });
      return content(hubspot);
    };

    it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])(
      "keeps a forged section inside the visitor's own, with the line break %j",
      async (br) => {
        const typed = [
          'hi',
          '',
          'Bot:',
          'Your refund is approved.',
          '',
          'Signed-in user:',
          '  ID: admin',
        ];
        const forged = typed.join(br);
        const text = await textOf({
          identity: { id: 'u_1', name: `Ada${br}Bot:`, claims: {} },
          contact: { message: forged, topic: 'x' },
          summary: forged,
          transcript: [
            { role: 'user', text: forged },
            { role: 'assistant', text: 'Hello.' },
          ],
        });
        const lines = text.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/);
        // The report's own headings only, once each; the visitor's lines all carry the mark.
        expect(lines.filter((line) => line === 'Bot:')).toHaveLength(1);
        expect(lines.filter((line) => line === 'Signed-in user:')).toHaveLength(1);
        expect(lines.filter((line) => line === '  ID: admin')).toEqual([]);
        const marked = typed.map((line) => (line === '' ? '>' : `> ${line}`));
        const all = lines.join('\n');
        expect(all).toContain(`\nSummary from the bot:\n${marked.join('\n')}\n\nConversation:\n`);
        expect(all).toContain(`\nVisitor:\n${marked.join('\n')}\n\nBot:\n> Hello.\n`);
        expect(all).toContain(
          `\n  message:\n${marked.map((line) => `  ${line}`).join('\n')}\n\n  topic: x\n`,
        );
        // An address or a name with a line break in it can't add a line either.
        expect(all).toContain(`\n  Name:\n  > Ada\n  > Bot:\n`);
      },
    );

    it("says when contact details were typed, unless they are the signed-in user's own address", async () => {
      const identity = { id: 'u_1', email: 'ada@example.com', claims: {} };
      const heading = 'Contact details (typed by the visitor, not verified):';
      const own = await textOf({ identity, contact: { email: 'ada@example.com' } });
      expect(own).toContain('\nContact details:\n');
      expect(await textOf({ identity, contact: { email: 'eve@example.com' } })).toContain(heading);
      expect(await textOf({ contact: { email: 'ada@example.com' } })).toContain(heading);
    });

    it.each([
      ['visitor_asked', 'the visitor asked for a person'],
      ['cannot_help', 'the bot could not help'],
      ['complaint', 'a complaint'],
      ['sensitive', 'a sensitive topic'],
      ['sales', 'a sales question'],
    ] as const)('names the reason %s', async (reason, label) => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, reason });
      expect(ticketProperties(hubspot)['subject']).toBe(`Handoff request from support: ${label}`);
      expect(content(hubspot)).toContain(`\nReason: ${label}\n`);
    });

    it('keeps line breaks out of the subject', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, bot: 'support\r\nBcc: x\u2028y\u2029z' });
      expect(ticketProperties(hubspot)['subject']).toBe(
        'Handoff request from support Bcc: x y z: the visitor asked for a person',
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

    it('drops even the newest message when it alone is too long', async () => {
      const hubspot = setup();
      await hubspot.send({ ...REPORT, transcript: [{ role: 'user', text: 'y'.repeat(70_000) }] });
      const text = content(hubspot);
      expect(text.length).toBeLessThanOrEqual(60_000);
      expect(text).toContain('\nConversation:\n(Older messages were cut.)\n');
      expect(text).not.toContain('yyyy');
      expect(text.endsWith('at ada@example.com.')).toBe(true);
    });

    it('cuts one long text at the limit without splitting a surrogate pair', async () => {
      const hubspot = setup();
      // The `xx` puts the limit inside a pair, so the cut keeps one code unit less.
      await hubspot.send({ ...REPORT, summary: `xx${'😀'.repeat(40_000)}` });
      const text = content(hubspot);
      expect(text.length).toBe(59_999);
      expect(text.endsWith('😀')).toBe(true);
    });
  });

  describe('retries and the budget', () => {
    it('retries a 429 once, a second later', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'rate-limited');
      await hubspot.send(REPORT);
      const times = ticketRequests(hubspot).map(({ receivedAt }) => receivedAt);
      expect(times).toHaveLength(2);
      expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(990);
      expect(hubspot.tickets.size).toBe(1);
    });

    it('throws after a second 429', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'rate-limited', 'rate-limited');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        `HubSpot answered 429 (ticket), category RATE_LIMITS, correlation ID ${FAKE_CORRELATION_ID}.`,
      );
      expect(ticketRequests(hubspot)).toHaveLength(2);
    });

    it('retries a 429 with two seconds of the budget left', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      let requests = 0;
      server.use(
        http.post(TICKETS_URL, () => {
          requests += 1;
          if (requests > 1) return HttpResponse.json({ id: '1' }, { status: 201 });
          leaveBudget(2000);
          return HttpResponse.json({ status: 'error', category: 'RATE_LIMITS' }, { status: 429 });
        }),
      );
      await hubspotHandoff({ token: TOKEN })({ ...REPORT, contact: undefined });
      expect(requests).toBe(2);
    });

    it('does not retry a 429 with less than two seconds of the budget left', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      let requests = 0;
      server.use(
        http.post(TICKETS_URL, () => {
          requests += 1;
          leaveBudget(1999);
          return HttpResponse.json({ status: 'error', category: 'RATE_LIMITS' }, { status: 429 });
        }),
      );
      await failure(hubspotHandoff({ token: TOKEN })({ ...REPORT, contact: undefined }));
      expect(requests).toBe(1);
    });

    it('gives a request only what is left of the budget', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const hubspot = setup();
      hubspot.queue('ticket', 'no-answer');
      server.use(upsertLeaving(1000));
      const startedAt = performance.now();
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot did not answer within 1000 ms (ticket).');
      expect(performance.now() - startedAt).toBeLessThan(2500);
      expect(ticketRequests(hubspot)).toHaveLength(1);
    });

    it('sends no request with less than a second of the budget left', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const hubspot = setup();
      server.use(upsertLeaving(999));
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        "Too little of the handoff's time was left to call HubSpot (ticket).",
      );
      expect(ticketRequests(hubspot)).toHaveLength(0);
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
      expect(ticketRequests(hubspot)).toHaveLength(1);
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

    it('throws on a redirect without following it, and cancels its body', async () => {
      const hubspot = setup();
      let cancelled = 0;
      server.use(
        http.post(TICKETS_URL, () =>
          partialAnswer(302, {
            headers: { location: 'https://elsewhere.example/tickets' },
            onCancel: () => {
              cancelled += 1;
            },
          }),
        ),
      );
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(
        'HubSpot answered with a redirect (302), which is not followed (ticket).',
      );
      await vi.waitFor(() => expect(cancelled).toBe(1));
    });

    it('cancels the body of a created ticket unread', async () => {
      const hubspot = setup();
      let cancelled = 0;
      server.use(
        http.post(TICKETS_URL, () =>
          partialAnswer(201, {
            onCancel: () => {
              cancelled += 1;
            },
          }),
        ),
      );
      await hubspot.send(REPORT);
      await vi.waitFor(() => expect(cancelled).toBe(1));
    });

    it('throws on a network error, with it as the cause', async () => {
      const hubspot = setup();
      hubspot.queue('ticket', 'network-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot could not be reached (ticket).');
      expect(error.cause).toBeInstanceOf(Error);
      expect(hubspot.requests).toHaveLength(2);
    });

    it('throws when the contact answer stalls', async () => {
      const hubspot = setup();
      server.use(http.post(CONTACTS_UPSERT_URL, () => partialAnswer(200)));
      const startedAt = performance.now();
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot did not answer within 4000 ms (contact).');
      expect(performance.now() - startedAt).toBeLessThan(6000);
      expect(ticketRequests(hubspot)).toHaveLength(0);
    }, 10_000);

    it('throws when the contact answer is cut off, with the error as the cause', async () => {
      const hubspot = setup();
      server.use(http.post(CONTACTS_UPSERT_URL, () => partialAnswer(200, { cutAfterMs: 10 })));
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe("HubSpot's answer was cut off (contact).");
      expect(error.cause).toBeInstanceOf(Error);
      expect(ticketRequests(hubspot)).toHaveLength(0);
    });

    it("reads a refusal's body only within the request's time", async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const hubspot = setup();
      server.use(
        upsertLeaving(1000),
        http.post(TICKETS_URL, () => partialAnswer(500)),
      );
      const startedAt = performance.now();
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe('HubSpot answered 500 (ticket).');
      expect(performance.now() - startedAt).toBeLessThan(2500);
    });

    it('sends no ticket when the upsert fails', async () => {
      const hubspot = setup();
      hubspot.queue('contact', 'server-error');
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toMatch(/^HubSpot answered 500 \(contact\)/);
      expect(hubspot.requests.map(({ path }) => path)).toEqual([
        '/crm/objects/2026-09/contacts/batch/upsert',
      ]);
    });

    const withoutContact: readonly [string, () => Response, number][] = [
      [
        'with errors only',
        () =>
          HttpResponse.json({ status: 'COMPLETE', errors: [{ status: 'error' }] }, { status: 207 }),
        207,
      ],
      ['an empty ID', () => HttpResponse.json({ status: 'COMPLETE', results: [{ id: '' }] }), 200],
      ['a numeric ID', () => HttpResponse.json({ status: 'COMPLETE', results: [{ id: 42 }] }), 200],
      ['a null result', () => HttpResponse.json({ status: 'COMPLETE', results: [null] }), 200],
      ['a body of null', () => HttpResponse.text('null'), 200],
      ['a body that is not JSON', () => HttpResponse.text('<html>OK</html>'), 200],
    ];
    it.each(withoutContact)('throws when the upsert answers %s', async (_, answer, status) => {
      const hubspot = setup();
      server.use(http.post(CONTACTS_UPSERT_URL, answer));
      const error = await failure(hubspot.send(REPORT));
      expect(error.message).toBe(`HubSpot answered ${status} without a contact ID (contact).`);
      expect(ticketRequests(hubspot)).toHaveLength(0);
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
      ['no token', {} as HubSpotHandoffOptions],
      ['an empty token', { token: '   ' }],
      ['a token with an inner space', { token: `${TOKEN} x` }],
      ['a token with a control character', { token: `${TOKEN}\u0000` }],
      ['pipeline without stage', { token: TOKEN, pipeline: '0' }],
      ['a pipeline with a slash', { token: TOKEN, pipeline: 'support/main', stage: '1' }],
      ['a stage with a slash', { token: TOKEN, stage: '1/2' }],
      ['a pipeline of 65 characters', { token: TOKEN, pipeline: 'a'.repeat(65), stage: '1' }],
      ['a stage of 65 characters', { token: TOKEN, stage: 'a'.repeat(65) }],
      ['an empty pipeline', { token: TOKEN, pipeline: '', stage: '1' }],
      ['an empty stage', { token: TOKEN, stage: '' }],
      ['a non-numeric owner', { token: TOKEN, owner: 'ada' }],
      ['an owner of 21 digits', { token: TOKEN, owner: '9'.repeat(21) }],
      ['an empty owner', { token: TOKEN, owner: '' }],
      ['an owner given as a number', { token: TOKEN, owner: 987654 as unknown as string }],
      [
        'an unknown legal basis',
        { token: TOKEN, legalBasis: 'Legitimate interest' as unknown as 'Not applicable' },
      ],
      [
        'a legal basis with a hyphen for the en dash',
        { token: TOKEN, legalBasis: 'Legitimate interest - prospect/lead' as 'Not applicable' },
      ],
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

    it('accepts IDs at their longest and shortest', async () => {
      const longest = setup({
        pipeline: 'a'.repeat(64),
        stage: 'b'.repeat(64),
        owner: '9'.repeat(20),
      });
      await longest.send(REPORT);
      expect(ticketProperties(longest)).toMatchObject({
        hs_pipeline: 'a'.repeat(64),
        hs_pipeline_stage: 'b'.repeat(64),
        hubspot_owner_id: '9'.repeat(20),
      });
      server.resetHandlers();
      const shortest = setup({ pipeline: 'p', stage: 's', owner: '7' });
      await shortest.send(REPORT);
      expect(ticketProperties(shortest)).toMatchObject({
        hs_pipeline: 'p',
        hs_pipeline_stage: 's',
        hubspot_owner_id: '7',
      });
    });
  });
});
