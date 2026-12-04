import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';
import { askdare, askdareTesting } from './vitest.aliases.ts';

// Live tests against real APIs. Run only on demand (`pnpm smoke`), never in `pnpm test`.
// Secrets come from git-ignored env files (see docs/live-testing.md): .env.smoke.local wins,
// otherwise the site's or the starter's own env file is reused so the key exists in one place only.
// The first file that holds a key is loaded: the site's may carry only a vector store ID.
// .env.smoke.local is loaded in any case: it may hold only the S3 and R2 buckets' keys.
const smokeFile = '.env.smoke.local';
const smokeEnv = existsSync(smokeFile) ? parseEnv(readFileSync(smokeFile, 'utf8')) : undefined;
if (smokeEnv) process.loadEnvFile(smokeFile);
for (const file of smokeEnv?.['OPENAI_API_KEY']
  ? []
  : ['site/.env.local', 'site/.env', 'examples/starter/.env.local', 'examples/starter/.env']) {
  if (existsSync(file) && parseEnv(readFileSync(file, 'utf8'))['OPENAI_API_KEY']) {
    process.loadEnvFile(file);
    break;
  }
}
// process.env stores strings, so assigning undefined would set "undefined".
for (const [name, fallback] of [
  ['SMOKE_MODEL', 'ASKDARE_MODEL'],
  ['SMOKE_VECTOR_STORE_ID', 'KB_VECTOR_STORE_ID'],
] as const) {
  const value = process.env[fallback];
  if (!process.env[name] && value) process.env[name] = value;
}

export default defineConfig({
  // Add-ons' smoke tests import @boldare/askdare by name, and the job has no build step: the source.
  resolve: { alias: [askdareTesting, askdare] },
  test: {
    include: ['packages/*/src/**/*.smoke.ts'],
  },
});
