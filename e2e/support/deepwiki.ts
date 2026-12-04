/**
 * The stand-in for DeepWiki's MCP server (e2e/servers/deepwiki.mjs): HTTPS with the certificate
 * the test webhook makes, which the site trusts through NODE_EXTRA_CA_CERTS.
 */
export const DEEPWIKI_PORT = 4140;
export const DEEPWIKI_URL = `https://127.0.0.1:${DEEPWIKI_PORT}/mcp`;
/** Plain HTTP, for the health check and for tests to read the calls that arrived. */
export const DEEPWIKI_DEBUG = 'http://127.0.0.1:4141';
/** What the stand-in answers a question about boldare/askdare. */
export const DEEPWIKI_ANSWER =
  'The handler verifies the session token with CHAT_SECRET before every request.';

export interface DeepwikiCall {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export async function deepwikiCalls(): Promise<readonly DeepwikiCall[]> {
  const response = await fetch(`${DEEPWIKI_DEBUG}/debug/calls`);
  return (await response.json()) as DeepwikiCall[];
}
