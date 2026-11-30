import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/client/validators/cf-worker';

/** The most one HTTP response of the server may carry; the read stops there. */
export const MAX_RESPONSE_BYTES: number = 1_048_576;

/** A response of the MCP server went past `MAX_RESPONSE_BYTES`. */
export class McpResponseTooLargeError extends Error {
  constructor() {
    super('the MCP server sent more than 1 MB in one response');
    this.name = 'McpResponseTooLargeError';
  }
}

/** Headers the transport sets itself; `headers` may not replace them. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'host',
  'last-event-id',
  'mcp-protocol-version',
  'mcp-session-id',
  'transfer-encoding',
]);

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** `headers` returned something that can't be sent; says so without quoting it. */
export class McpHeadersError extends Error {
  constructor() {
    super('headers must return an object of header names and string values');
    this.name = 'McpHeadersError';
  }
}

/** Checks what `headers` returned, so a mistake fails before anything is sent. */
export function checkHeaders(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new McpHeadersError();
  }
  const headers: Record<string, string> = {};
  for (const [name, header] of Object.entries(value)) {
    if (
      !HEADER_NAME.test(name) ||
      RESERVED_HEADERS.has(name.toLowerCase()) ||
      typeof header !== 'string' ||
      /[\r\n\0]/.test(header)
    ) {
      throw new McpHeadersError();
    }
    headers[name] = header;
  }
  return headers;
}

/** Cuts a response body off at `MAX_RESPONSE_BYTES`, so a server can't fill the memory. */
function capped(response: Response): Response {
  if (!response.body) return response;
  let read = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength;
        if (read > MAX_RESPONSE_BYTES) controller.error(new McpResponseTooLargeError());
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/** `fetch` for the transport: never cached, and every response capped. */
async function cappedFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  // `cache` is in the Fetch standard but not in Node's types; Node's fetch accepts it.
  return capped(await fetch(input, { ...init, cache: 'no-store' } as RequestInit));
}

const validator = new CfWorkerJsonSchemaValidator();

/**
 * Opens a connection for one operation (a listing or a call) and closes it after. A session is
 * never shared between operations, so one visitor's headers never carry another's call.
 *
 * The client declares no capabilities (no sampling, roots or elicitation) and fulfils no input
 * request, so a server can't ask the model to write, read the app's files or prompt the visitor.
 * Redirects fail the request, so the headers only ever reach the configured URL.
 */
export async function withConnection<T>(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  timeoutMs: number,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers, redirect: 'error' },
    fetch: cappedFetch,
    redirectPolicy: 'same-origin',
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 1_000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  const client = new Client(
    { name: 'askdare', version: '1.0.0' },
    {
      capabilities: {},
      jsonSchemaValidator: validator,
      inputRequired: { autoFulfill: false },
      // A paginated listing of up to 32 pages; a server that needs more fails the listing.
      listMaxPages: 32,
    },
  );
  try {
    await client.connect(transport, { signal, timeout: timeoutMs });
    return await run(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}
