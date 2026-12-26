// The packages askdare publishes, in release order: the core first, since every add-on needs it.
// release-packages.mjs releases them and verify-packs.mjs installs them in a fresh app and imports
// each one's `provides`. published-packages.test.mjs fails when a publishable package of the
// workspace is missing here.
export const PUBLISHED_PACKAGES = [
  { dir: 'packages/askdare', name: '@boldare/askdare', provides: 'defineBot' },
  { dir: 'packages/askdare-upstash', name: '@boldare/askdare-upstash', provides: 'upstashStore' },
  { dir: 'packages/askdare-otel', name: '@boldare/askdare-otel', provides: 'otelUsage' },
  { dir: 'packages/askdare-postgres', name: '@boldare/askdare-postgres', provides: 'migrate' },
  { dir: 'packages/askdare-admin', name: '@boldare/askdare-admin', provides: 'adminDashboard' },
  { dir: 'packages/askdare-s3', name: '@boldare/askdare-s3', provides: 's3Files' },
  { dir: 'packages/askdare-mcp', name: '@boldare/askdare-mcp', provides: 'mcpTools' },
  { dir: 'packages/askdare-hubspot', name: '@boldare/askdare-hubspot', provides: 'hubspotHandoff' },
  { dir: 'packages/askdare-zendesk', name: '@boldare/askdare-zendesk', provides: 'zendeskHandoff' },
  { dir: 'packages/askdare-slack', name: '@boldare/askdare-slack', provides: 'slackLiveChannel' },
  { dir: 'packages/askdare-ai-sdk', name: '@boldare/askdare-ai-sdk', provides: 'askdareTransport' },
  { dir: 'packages/askdare-ag-ui', name: '@boldare/askdare-ag-ui', provides: 'AskdareAgent' },
  { dir: 'packages/askdare-anthropic', name: '@boldare/askdare-anthropic', provides: 'anthropic' },
];
