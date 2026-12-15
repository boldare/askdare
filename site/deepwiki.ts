import { mcpTools } from '@boldare/askdare-mcp';

/** The repository the docs bot asks about, fixed in `allow`: the model can't choose another. */
export const DEEPWIKI_REPO = 'boldare/askdare';

/**
 * DeepWiki's public MCP server (docs.devin.ai/work-with-devin/deepwiki-mcp): free, no sign-in,
 * Streamable HTTP, read-only questions about public GitHub repositories. The docs bot asks it
 * about askdare's own source when the docs don't answer (docs/recipe-mcp.md).
 *
 * The end-to-end tests point it at a stand-in (e2e/servers/deepwiki.mjs) that lists the same
 * definition, so the pinned fingerprint is checked there too; never set the variable elsewhere.
 */
export const deepwiki = mcpTools({
  server: 'deepwiki',
  url: process.env.ASKDARE_E2E_DEEPWIKI_URL || 'https://mcp.deepwiki.com/mcp',
  allow: [
    {
      // Formerly `ask_question`, a name DeepWiki still accepts but no longer lists, and askdare
      // only allows listed tools.
      name: 'ask_wiki_question',
      // `askdare doctor` prints it. A changed description or schema is a new instruction to the
      // model, so the tool sits out every turn until its new definition is read and pinned.
      fingerprint: 'sha256:d8676b264e2cf481676f220907cf3d11',
      // DeepWiki doesn't mark its tools readOnlyHint, so allow must choose. The tool answers a
      // question about public code and changes nothing, so it runs without the visitor's
      // approval; what goes to DeepWiki is the model's question, as the instructions say.
      approval: false,
      // The model's schema has no repoName, and a call that sets it is refused.
      arguments: { repoName: DEEPWIKI_REPO },
    },
  ],
  // An answer took 10-11 s when measured (2026-12-02): over the 10 s default.
  timeoutMs: 30_000,
});
