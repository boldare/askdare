// A fake Zendesk for the tests, written from Zendesk's API reference: the client credentials
// token endpoint and ticket creation with `Idempotency-Key`. Not exported by the package.
import { type HttpHandler, HttpResponse, http } from 'msw';

/**
 * An answer the test scripts instead of the fake's own: a status, a hang, a network error, or a
 * function for anything else, such as moving the clock before answering.
 */
export type ScriptedAnswer =
  | {
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: unknown;
    }
  | 'hang'
  | 'network'
  | ((request: Request) => Response | Promise<Response>);

export interface RecordedRequest {
  readonly headers: Headers;
  readonly body: string;
}

export interface FakeTicket {
  readonly id: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface FakeZendeskOptions {
  readonly subdomain: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The scopes an admin allowed on the client. Default `['tickets:write']`. */
  readonly allowedScopes?: readonly string[];
  /** The account's groups: another `group_id` gets `422 RecordInvalid`. */
  readonly groups?: readonly number[];
}

export interface FakeZendesk {
  readonly handlers: readonly HttpHandler[];
  readonly tokenRequests: RecordedRequest[];
  readonly ticketRequests: RecordedRequest[];
  /** The tickets created, one per idempotency key. */
  readonly tickets: FakeTicket[];
  /** Every access token issued, in order. */
  readonly issued: string[];
  /** Answers the next requests to the endpoint with these, in order, then behaves again. */
  readonly script: (endpoint: 'token' | 'tickets', ...answers: ScriptedAnswer[]) => void;
  /** Revokes every token issued so far, as when the client's agent loses its role. */
  readonly revokeTokens: () => void;
}

const MIN_LIFETIME_S = 300;
const MAX_LIFETIME_S = 172_800;

/** Answers with a network error once the client gives up, or after five seconds. */
async function hang(request: Request): Promise<Response> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    request.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
  return HttpResponse.error();
}

async function scripted(answer: ScriptedAnswer, request: Request): Promise<Response> {
  if (answer === 'network') return HttpResponse.error();
  if (answer === 'hang') return hang(request);
  if (typeof answer === 'function') return answer(request);
  const headers = new Headers(answer.headers);
  if (answer.body === undefined) return new HttpResponse(null, { status: answer.status, headers });
  headers.set('content-type', 'application/json');
  return new HttpResponse(JSON.stringify(answer.body), { status: answer.status, headers });
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function fakeZendesk(options: FakeZendeskOptions): FakeZendesk {
  const origin = `https://${options.subdomain}.zendesk.com`;
  const allowed = new Set(options.allowedScopes ?? ['tickets:write']);
  const tokens = new Map<string, { readonly expiresAt: number; readonly scopes: Set<string> }>();
  const idempotency = new Map<string, { readonly body: string; readonly ticket: FakeTicket }>();
  const queues = { token: [] as ScriptedAnswer[], tickets: [] as ScriptedAnswer[] };
  const tokenRequests: RecordedRequest[] = [];
  const ticketRequests: RecordedRequest[] = [];
  const tickets: FakeTicket[] = [];
  const issued: string[] = [];

  const tokenHandler = http.post(`${origin}/oauth/tokens`, async ({ request }) => {
    const text = await request.text();
    tokenRequests.push({ headers: request.headers, body: text });
    const next = queues.token.shift();
    if (next) return scripted(next, request);

    const body = parseJson(text);
    if (!request.headers.get('content-type')?.startsWith('application/json') || !body) {
      return HttpResponse.json({ error: 'invalid_request' }, { status: 400 });
    }
    if (body['grant_type'] !== 'client_credentials') {
      return HttpResponse.json({ error: 'unsupported_grant_type' }, { status: 400 });
    }
    if (body['client_id'] !== options.clientId || body['client_secret'] !== options.clientSecret) {
      return HttpResponse.json(
        { error: 'invalid_client', error_description: 'Client authentication failed.' },
        { status: 401 },
      );
    }
    const scopes = new Set(typeof body['scope'] === 'string' ? body['scope'].split(' ') : []);
    if (scopes.size === 0 || [...scopes].some((scope) => !allowed.has(scope))) {
      return HttpResponse.json({ error: 'invalid_scope' }, { status: 400 });
    }
    const lifetime = body['expires_in'] ?? 1800;
    if (
      typeof lifetime !== 'number' ||
      !Number.isInteger(lifetime) ||
      lifetime < MIN_LIFETIME_S ||
      lifetime > MAX_LIFETIME_S
    ) {
      return HttpResponse.json({ error: 'invalid_request' }, { status: 400 });
    }
    const accessToken = `fake-token-${crypto.randomUUID()}`;
    tokens.set(accessToken, { expiresAt: Date.now() + lifetime * 1000, scopes });
    issued.push(accessToken);
    return HttpResponse.json({
      access_token: accessToken,
      token_type: 'bearer',
      scope: [...scopes].join(' '),
      expires_in: lifetime,
    });
  });

  const ticketsHandler = http.post(`${origin}/api/v2/tickets`, async ({ request }) => {
    const text = await request.text();
    ticketRequests.push({ headers: request.headers, body: text });
    const next = queues.tickets.shift();
    if (next) return scripted(next, request);

    const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
    const token = bearer === undefined ? undefined : tokens.get(bearer);
    if (!token || token.expiresAt <= Date.now()) {
      return HttpResponse.json({ error: "Couldn't authenticate you" }, { status: 401 });
    }
    if (!token.scopes.has('tickets:write')) {
      return HttpResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const key = request.headers.get('idempotency-key');
    const seen = key === null ? undefined : idempotency.get(key);
    if (seen) {
      if (seen.body !== text) {
        return HttpResponse.json({ error: 'IdempotentRequestError' }, { status: 400 });
      }
      return HttpResponse.json(
        { ticket: { id: seen.ticket.id, ...seen.ticket.fields } },
        { status: 201, headers: { 'x-idempotency-lookup': 'hit' } },
      );
    }
    const fields = parseJson(text)?.['ticket'];
    const comment =
      typeof fields === 'object' && fields !== null && 'comment' in fields
        ? fields.comment
        : undefined;
    if (
      typeof fields !== 'object' ||
      fields === null ||
      typeof comment !== 'object' ||
      comment === null ||
      !('body' in comment) ||
      typeof comment.body !== 'string'
    ) {
      return HttpResponse.json({ error: 'RecordInvalid' }, { status: 422 });
    }
    if (
      'group_id' in fields &&
      options.groups !== undefined &&
      !options.groups.includes(fields.group_id as number)
    ) {
      return HttpResponse.json(
        { error: 'RecordInvalid', description: 'Record validation errors' },
        { status: 422 },
      );
    }
    const ticket: FakeTicket = {
      id: tickets.length + 1,
      fields: fields as Record<string, unknown>,
    };
    tickets.push(ticket);
    if (key !== null) idempotency.set(key, { body: text, ticket });
    return HttpResponse.json(
      { ticket: { id: ticket.id, ...ticket.fields } },
      { status: 201, headers: { 'x-idempotency-lookup': 'miss' } },
    );
  });

  return {
    handlers: [tokenHandler, ticketsHandler],
    tokenRequests,
    ticketRequests,
    tickets,
    issued,
    script(endpoint, ...answers) {
      queues[endpoint].push(...answers);
    },
    revokeTokens() {
      tokens.clear();
    },
  };
}
