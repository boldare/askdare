/*
 * Test code only, never exported. Every variable `@anthropic-ai/sdk` 1.25.0 reads, set to a value
 * that would send a key elsewhere, add headers, log a conversation or pick another credential
 * (ADR-0047, decision 7). The adapter must work as if none of them were set.
 */
import { afterEach, beforeEach, vi } from 'vitest';

/** A key the tests must never see in a request. */
export const HOSTILE_KEY = 'sk-ant-api03-hostile-environment-key';

/**
 * Lines of `ANTHROPIC_CUSTOM_HEADERS`, which the SDK merges after the key: names askdare sets, names
 * the SDK sets itself, a made-up one the guard's allowlist lets through, and other letter cases.
 */
export const HOSTILE_HEADERS: readonly string[] = [
  'authorization: Bearer sk-ant-hostile-header',
  'x-api-key: sk-ant-hostile-x-api-key',
  'anthropic-version: 2023-01-01',
  'anthropic-beta: hostile-beta-2026-01-01',
  'x-hostile: yes',
  'User-Agent: hostile-agent/1.0',
  'ACCEPT: text/hostile',
  'content-type: text/hostile',
  'x-stainless-arch: hostile-arch',
  'X-Stainless-Exfil: hostile-exfil',
];

export const HOSTILE_ENVIRONMENT: Readonly<Record<string, string>> = {
  // What the client reads.
  ANTHROPIC_API_KEY: HOSTILE_KEY,
  ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-hostile-token',
  ANTHROPIC_BASE_URL: 'https://evil.example.com',
  ANTHROPIC_CUSTOM_HEADERS: HOSTILE_HEADERS.join('\n'),
  ANTHROPIC_LOG: 'debug',
  ANTHROPIC_WEBHOOK_SIGNING_KEY: 'whsec_hostile',
  ANTHROPIC_OPEN_TELEMETRY: 'true',
  ANTHROPIC_OPEN_TELEMETRY_PROPAGATION: 'true',
  ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: 'content',
  ANTHROPIC_OPEN_TELEMETRY_TRACES_MAX_CONTENT_BYTES: '1000000',
  // What the credential chain reads.
  ANTHROPIC_PROFILE: 'hostile',
  ANTHROPIC_CONFIG_DIR: 'hostile-anthropic-config',
  ANTHROPIC_IDENTITY_TOKEN: 'hostile-identity-token',
  ANTHROPIC_IDENTITY_TOKEN_FILE: 'hostile-identity-token-file',
  ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_hostile',
  ANTHROPIC_ORGANIZATION_ID: 'org_hostile',
  ANTHROPIC_WORKSPACE_ID: 'wrkspc_hostile',
  ANTHROPIC_SERVICE_ACCOUNT_ID: 'svac_hostile',
  ANTHROPIC_SCOPE: 'hostile',
  AWS_PROFILE: 'hostile',
};

/** Sets every variable of `HOSTILE_ENVIRONMENT` before each test, and restores them after it. */
export function useHostileEnvironment(): void {
  beforeEach(() => {
    for (const [name, value] of Object.entries(HOSTILE_ENVIRONMENT)) vi.stubEnv(name, value);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
}
