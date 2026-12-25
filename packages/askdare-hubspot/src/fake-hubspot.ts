import { delay, type HttpHandler, HttpResponse, http } from 'msw';
import { LEGAL_BASES, LEGAL_BASIS_PROPERTY } from './contact-refusal';
import { HUBSPOT_API, HUBSPOT_API_VERSION, type HubSpotStep } from './request';

/** One request as the fake saw it. */
export interface FakeHubSpotRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** From `performance.now()`, which tests that fake `Date` leave running. */
  readonly receivedAt: number;
}

export interface FakeTicket {
  readonly id: string;
  readonly properties: Readonly<Record<string, string>>;
  readonly associations: unknown;
}

/** A one-off answer a test queues for the next request of a step. */
export type FakeAnswer =
  | 'rate-limited'
  | 'conflict-property'
  | 'conflict-exists'
  | 'invalid-content'
  | 'server-error'
  | 'redirect'
  | 'network-error'
  | 'no-answer';

export interface FakeHubSpot {
  readonly handlers: readonly HttpHandler[];
  readonly requests: FakeHubSpotRequest[];
  /** Contact IDs by email. */
  readonly contacts: Map<string, string>;
  /** Tickets by `askdare_handoff_id`. */
  readonly tickets: Map<string, FakeTicket>;
  queue(step: HubSpotStep, ...answers: FakeAnswer[]): void;
}

export interface FakeHubSpotOptions {
  /** The only token the fake accepts. */
  readonly token: string;
  /** Whether the account has the `askdare_handoff_id` property. Default: true. */
  readonly handoffIdProperty?: boolean;
  /** Whether that property requires unique values. Default: true. */
  readonly uniqueValues?: boolean;
  /**
   * Whether the account's data privacy settings are on, so a new contact needs `hs_legal_basis`.
   * Default: false.
   */
  readonly legalBasisRequired?: boolean;
  /** The ticket pipelines and their statuses. Default: HubSpot's original one, `0` with `1` to `4`. */
  readonly pipelines?: Readonly<Record<string, readonly string[]>>;
  /** The owners' IDs. Default: undefined, a key without the scope that reads owners. */
  readonly owners?: readonly string[];
}

export const FAKE_CORRELATION_ID = 'a1b2c3d4-0000-4000-8000-123456789abc';
export const CONTACTS_UPSERT_URL: string = `${HUBSPOT_API}/crm/objects/${HUBSPOT_API_VERSION}/contacts/batch/upsert`;
export const HANDOFF_ID_PROPERTY_URL: string = `${HUBSPOT_API}/crm/properties/${HUBSPOT_API_VERSION}/tickets/askdare_handoff_id`;
export const TICKETS_URL: string = `${HUBSPOT_API}/crm/objects/${HUBSPOT_API_VERSION}/tickets`;

const failure = (status: number, category: string, message: string, extra = {}): Response =>
  HttpResponse.json(
    { status: 'error', message, correlationId: FAKE_CORRELATION_ID, category, ...extra },
    { status },
  );

const invalidValues = (errors: readonly Record<string, unknown>[]): string =>
  `Property values were not valid: ${JSON.stringify(errors)}`;

async function oneOff(answer: FakeAnswer, body: unknown): Promise<Response> {
  switch (answer) {
    case 'rate-limited':
      return failure(429, 'RATE_LIMITS', 'You have reached your ten_secondly_rolling limit.', {
        policyName: 'TEN_SECONDLY_ROLLING',
      });
    case 'conflict-property':
      return failure(409, 'CONFLICT', 'A ticket with askdare_handoff_id already exists.');
    case 'conflict-exists':
      return failure(409, 'OBJECT_ALREADY_EXISTS', 'Object already exists.');
    case 'invalid-content': {
      const content = (body as { properties?: { content?: string } }).properties?.content ?? '';
      return failure(
        400,
        'VALIDATION_ERROR',
        invalidValues([{ isValid: false, message: `${content} was not valid`, name: 'content' }]),
      );
    }
    case 'server-error':
      return failure(500, 'INTERNAL_ERROR', 'Something went wrong.');
    case 'redirect':
      return new HttpResponse(null, {
        status: 302,
        headers: { location: 'https://elsewhere.example/tickets' },
      });
    case 'network-error':
      return HttpResponse.error();
    case 'no-answer':
      await delay('infinite');
      return HttpResponse.error();
  }
}

/** HubSpot's contacts upsert and ticket create, in memory, as msw handlers. */
export function fakeHubSpot(options: FakeHubSpotOptions): FakeHubSpot {
  const requests: FakeHubSpotRequest[] = [];
  const contacts = new Map<string, string>();
  const tickets = new Map<string, FakeTicket>();
  const queued: Record<HubSpotStep, FakeAnswer[]> = {
    contact: [],
    ticket: [],
    property: [],
    pipeline: [],
    owner: [],
  };
  let lastId = 1000;
  const newId = (): string => {
    lastId += 1;
    return String(lastId);
  };

  async function receive(request: Request): Promise<{ body: unknown; authorized: boolean }> {
    const receivedAt = performance.now();
    const text = await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    requests.push({
      method: request.method,
      path: new URL(request.url).pathname,
      headers: Object.fromEntries(request.headers),
      body,
      receivedAt,
    });
    return {
      body,
      authorized: request.headers.get('authorization') === `Bearer ${options.token}`,
    };
  }

  const unauthorized = (): Response =>
    failure(401, 'INVALID_AUTHENTICATION', 'Authentication credentials not found.');

  const handlers = [
    // The shapes a live account answered with on 2026-12-24.
    http.get(HANDOFF_ID_PROPERTY_URL, async ({ request }) => {
      const { body, authorized } = await receive(request);
      if (!authorized) return unauthorized();
      const answer = queued.property.shift();
      if (answer) return oneOff(answer, body);
      if (options.handoffIdProperty === false) {
        return failure(404, 'OBJECT_NOT_FOUND', 'Property askdare_handoff_id does not exist.', {
          subCategory: 'Properties.PROPERTY_NOT_FOUND',
        });
      }
      return HttpResponse.json({
        name: 'askdare_handoff_id',
        type: 'string',
        fieldType: 'text',
        hasUniqueValue: options.uniqueValues !== false,
        archived: false,
      });
    }),
    // The next two: the shapes a live account answered with on 2026-12-25, a found owner excepted,
    // whose scope that key lacks. An unknown pipeline gets a page of HTML.
    http.get(
      `${HUBSPOT_API}/crm/pipelines/${HUBSPOT_API_VERSION}/tickets/:id`,
      async ({ request, params }) => {
        const { body, authorized } = await receive(request);
        if (!authorized) return unauthorized();
        const answer = queued.pipeline.shift();
        if (answer) return oneOff(answer, body);
        const id = String(params['id']);
        const stages = (options.pipelines ?? { '0': ['1', '2', '3', '4'] })[id];
        return stages
          ? HttpResponse.json({
              id,
              label: 'Support',
              stages: stages.map((each) => ({ id: each })),
            })
          : HttpResponse.html('<h2>HTTP ERROR 404</h2>', { status: 404 });
      },
    ),
    http.get(
      `${HUBSPOT_API}/crm/owners/${HUBSPOT_API_VERSION}/:id`,
      async ({ request, params }) => {
        const { body, authorized } = await receive(request);
        if (!authorized) return unauthorized();
        const answer = queued.owner.shift();
        if (answer) return oneOff(answer, body);
        if (!options.owners) {
          return failure(
            403,
            'MISSING_SCOPES',
            "This app hasn't been granted all required scopes.",
          );
        }
        const id = String(params['id']);
        return options.owners.includes(id)
          ? HttpResponse.json({ id, archived: false })
          : failure(404, 'OBJECT_NOT_FOUND', 'Owner does not exist.');
      },
    ),
    http.post(CONTACTS_UPSERT_URL, async ({ request }) => {
      const { body, authorized } = await receive(request);
      if (!authorized) return unauthorized();
      const answer = queued.contact.shift();
      if (answer) return oneOff(answer, body);
      const input = (body as { inputs: { id: string; properties: Record<string, string> }[] })
        .inputs[0];
      const email = input?.id ?? '';
      const known = contacts.get(email);
      const legalBasis = input?.properties[LEGAL_BASIS_PROPERTY];
      if (legalBasis !== undefined && !(LEGAL_BASES as readonly string[]).includes(legalBasis)) {
        return failure(
          400,
          'VALIDATION_ERROR',
          invalidValues([
            {
              isValid: false,
              message: `${legalBasis} was not one of the allowed options`,
              error: 'INVALID_OPTION',
              name: LEGAL_BASIS_PROPERTY,
            },
          ]),
        );
      }
      if (known === undefined && options.legalBasisRequired && legalBasis === undefined) {
        return failure(
          400,
          'VALIDATION_ERROR',
          'Cannot create object with type: CONTACT. The following required properties were missing: [hs_legal_basis]',
        );
      }
      const id = known ?? newId();
      contacts.set(email, id);
      return HttpResponse.json({
        status: 'COMPLETE',
        results: [{ id, properties: { email }, new: known === undefined }],
      });
    }),
    http.post(TICKETS_URL, async ({ request }) => {
      const { body, authorized } = await receive(request);
      if (!authorized) return unauthorized();
      const answer = queued.ticket.shift();
      if (answer) return oneOff(answer, body);
      const { properties, associations } = body as {
        properties: Record<string, string>;
        associations?: unknown;
      };
      // As HubSpot answers since API version 2026-09.
      const missing = ['hs_pipeline', 'hs_pipeline_stage'].filter((name) => !properties[name]);
      if (missing.length > 0) {
        return failure(
          400,
          'VALIDATION_ERROR',
          `Cannot create object with type: TICKET. The following required properties were missing: [${missing.join(', ')}]`,
        );
      }
      const handoffId = properties['askdare_handoff_id'];
      if (handoffId !== undefined && options.handoffIdProperty === false) {
        return failure(
          400,
          'VALIDATION_ERROR',
          invalidValues([
            {
              isValid: false,
              message: 'Property "askdare_handoff_id" does not exist',
              error: 'PROPERTY_DOESNT_EXIST',
              name: 'askdare_handoff_id',
            },
          ]),
        );
      }
      const existing = handoffId === undefined ? undefined : tickets.get(handoffId);
      if (existing) {
        return failure(
          400,
          'VALIDATION_ERROR',
          invalidValues([
            {
              isValid: false,
              message: `${existing.id} already has that value.`,
              name: 'askdare_handoff_id',
            },
          ]),
        );
      }
      const ticket = { id: newId(), properties, associations };
      if (handoffId !== undefined) tickets.set(handoffId, ticket);
      const now = new Date().toISOString();
      return HttpResponse.json(
        { id: ticket.id, properties, createdAt: now, updatedAt: now, archived: false },
        { status: 201 },
      );
    }),
  ];

  return {
    handlers,
    requests,
    contacts,
    tickets,
    queue: (step, ...answers) => {
      queued[step].push(...answers);
    },
  };
}
