// A real MCP server for the tests, built with the official SDK and served over Streamable HTTP
// on a loopback port, so the add-on's client runs its whole path: HTTP, headers, timeouts, sizes.
import { createServer, type Server as HttpServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type CallToolResult,
  Server,
  type Tool,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';

export interface TestTool {
  readonly definition: Tool;
  readonly call?: (args: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>;
}

export interface TestServer {
  readonly url: string;
  /** The tools `tools/list` returns; replace an entry to change a definition. */
  readonly tools: Map<string, TestTool>;
  /** Every HTTP request's headers, lowercased. */
  readonly requests: Record<string, string>[];
  /** What each `tools/call` received. */
  readonly calls: { readonly name: string; readonly args: Record<string, unknown> }[];
  /** How many `tools/list` requests arrived. */
  listings: number;
  /** Delays `tools/list`, in ms. */
  listDelayMs: number;
  /** Answers every HTTP request with this status instead. */
  failWith: number | undefined;
  /** The capabilities each `initialize` declared. */
  readonly clientCapabilities: unknown[];
  close(): Promise<void>;
}

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export async function startTestServer(tools: readonly TestTool[] = []): Promise<TestServer> {
  const state: Omit<TestServer, 'url' | 'close'> = {
    tools: new Map(tools.map((tool) => [tool.definition.name, tool])),
    requests: [],
    calls: [],
    listings: 0,
    listDelayMs: 0,
    failWith: undefined,
    clientCapabilities: [],
  };

  // Stateless: a server and a transport per request, as the SDK's own examples serve it.
  const mcp = (): Server => {
    const server = new Server(
      { name: 'askdare-test', version: '1.0.0' },
      { capabilities: { tools: { listChanged: false } } },
    );
    server.setRequestHandler('tools/list', async () => {
      state.listings += 1;
      if (state.listDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.listDelayMs));
      }
      return { tools: [...state.tools.values()].map((tool) => tool.definition) };
    });
    server.setRequestHandler('tools/call', async (request) => {
      const { name } = request.params;
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      state.calls.push({ name, args });
      const tool = state.tools.get(name);
      if (!tool?.call) return { content: [{ type: 'text', text: 'unknown' }], isError: true };
      return tool.call(args);
    });
    return server;
  };

  const http: HttpServer = createServer((request, response) => {
    void (async () => {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers[key] = value;
      }
      state.requests.push(headers);
      if (state.failWith !== undefined) {
        response.writeHead(state.failWith).end();
        return;
      }
      const payload = await body(request);
      try {
        const message = JSON.parse(payload.toString('utf8')) as {
          method?: string;
          params?: { capabilities?: unknown };
        };
        if (message.method === 'initialize') {
          state.clientCapabilities.push(message.params?.capabilities);
        }
      } catch {
        // Not JSON: the transport answers it.
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp().connect(transport);
      const answer = await transport.handleRequest(
        new Request(`http://127.0.0.1${request.url ?? '/'}`, {
          method: request.method ?? 'GET',
          headers,
          ...(payload.length > 0 ? { body: payload } : {}),
        }),
      );
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  });
}
