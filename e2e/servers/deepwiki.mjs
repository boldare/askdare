// A stand-in for DeepWiki's MCP server (https://mcp.deepwiki.com/mcp), which the docs bot asks
// about askdare's source (site/deepwiki.ts). Built with the official MCP SDK and served over
// Streamable HTTP, as the add-on's own tests do (packages/askdare-mcp/src/test-server.ts), so
// the site's client runs its whole path. `mcpTools` refuses plain http in production, and
// `next start` runs in production, so it serves HTTPS with the certificate e2e/servers/webhook.mjs
// made, which the site trusts through NODE_EXTRA_CA_CERTS. Start it after the webhook.
//
// It lists `ask_wiki_question` exactly as DeepWiki listed it on 2026-12-02, so the fingerprint
// the site pins matches here too; when DeepWiki changes it, update both together.
//
// HTTPS on DEEPWIKI_PORT: POST /mcp. HTTP on DEEPWIKI_DEBUG_PORT: GET /health, and
// GET /debug/calls for the `tools/call` requests received, oldest first.
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { Server, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';

const PORT = Number(process.env.DEEPWIKI_PORT ?? 4140);
const DEBUG_PORT = Number(process.env.DEEPWIKI_DEBUG_PORT ?? 4141);
const CERT_DIR = process.env.WEBHOOK_CERT_DIR ?? '';
if (!CERT_DIR) throw new Error('deepwiki.mjs needs WEBHOOK_CERT_DIR (made by webhook.mjs).');

/** The answer every question about askdare gets (e2e/support/deepwiki.ts). */
const ANSWER = process.env.DEEPWIKI_ANSWER ?? 'An answer from the DeepWiki stand-in.';

const ASK_WIKI_QUESTION = {
  name: 'ask_wiki_question',
  title: 'Ask Wiki Question',
  description:
    "Ask any question about a GitHub repository's codebase and get an AI-powered answer\ngrounded in its DeepWiki.",
  inputSchema: {
    type: 'object',
    properties: {
      repoName: {
        anyOf: [{ type: 'string' }, { items: { type: 'string' }, type: 'array' }],
        description: 'GitHub repository or list of repositories (max 10) in owner/repo format.',
      },
      question: { description: 'The question to ask about the repository.', type: 'string' },
    },
    required: ['repoName', 'question'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: { result: { type: 'string' } },
    required: ['result'],
    'x-fastmcp-wrap-result': true,
  },
};

// DeepWiki lists two more tools; the site doesn't allow them.
const READ_WIKI = (name, description) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties: {
      repoName: {
        description: 'GitHub repository in owner/repo format (e.g. "facebook/react").',
        type: 'string',
      },
    },
    required: ['repoName'],
    additionalProperties: false,
  },
});
const TOOLS = [
  ASK_WIKI_QUESTION,
  READ_WIKI('read_wiki_contents', 'View documentation about a GitHub repository.'),
  READ_WIKI('read_wiki_structure', 'Get a list of documentation topics for a GitHub repository.'),
];

/** Every `tools/call`, as received. */
const calls = [];

// Stateless: a server and a transport per request, as the SDK's own examples serve it.
const mcp = () => {
  const server = new Server(
    { name: 'deepwiki-stand-in', version: '1.0.0' },
    { capabilities: { tools: { listChanged: false } } },
  );
  server.setRequestHandler('tools/list', async () => ({ tools: TOOLS }));
  server.setRequestHandler('tools/call', async (request) => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    calls.push({ name, args });
    if (name !== 'ask_wiki_question' || args.repoName !== 'boldare/askdare') {
      // As DeepWiki answers a repository it hasn't indexed.
      return {
        content: [{ type: 'text', text: 'Error processing question: Repository not found.' }],
        isError: true,
      };
    }
    // As DeepWiki answers: the text, and the same text as structured content.
    return { content: [{ type: 'text', text: ANSWER }], structuredContent: { result: ANSWER } };
  });
  return server;
};

const body = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
};

createServer(
  {
    cert: readFileSync(join(CERT_DIR, 'cert.pem')),
    key: readFileSync(join(CERT_DIR, 'key.pem')),
  },
  (request, response) => {
    void (async () => {
      const headers = {};
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers[key] = value;
      }
      const payload = await body(request);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp().connect(transport);
      const answer = await transport.handleRequest(
        new Request(`https://127.0.0.1${request.url ?? '/'}`, {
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
  },
).listen(PORT, '127.0.0.1', () =>
  console.log(`DeepWiki stand-in on https://127.0.0.1:${PORT}/mcp`),
);

createHttpServer((request, response) => {
  const json = (status, value) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  if (request.url === '/health') return json(200, { ok: true });
  if (request.method === 'GET' && request.url === '/debug/calls') return json(200, calls);
  json(404, { error: 'not found' });
}).listen(DEBUG_PORT, '127.0.0.1');
