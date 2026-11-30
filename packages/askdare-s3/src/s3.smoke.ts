import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { type S3FilesOptions, s3Files } from './store';

// The FileStore contract against the maintainer's own AWS S3 and Cloudflare R2 buckets, before a
// release (ADR-0037, decision 8). Virtual-hosted URLs, which CI's MinIO doesn't cover. Each target
// runs only when its variables are set, in .env.smoke.local (docs/live-testing.md):
//   pnpm smoke packages/askdare-s3
const env = process.env;
const targets: { name: string; options: Omit<S3FilesOptions, 'prefix'> | undefined }[] = [
  {
    name: 'AWS S3',
    options:
      env['SMOKE_S3_BUCKET'] && env['SMOKE_S3_ACCESS_KEY_ID'] && env['SMOKE_S3_SECRET_ACCESS_KEY']
        ? {
            bucket: env['SMOKE_S3_BUCKET'],
            region: env['SMOKE_S3_REGION'] ?? 'us-east-1',
            credentials: {
              accessKeyId: env['SMOKE_S3_ACCESS_KEY_ID'],
              secretAccessKey: env['SMOKE_S3_SECRET_ACCESS_KEY'],
              sessionToken: env['SMOKE_S3_SESSION_TOKEN'],
            },
          }
        : undefined,
  },
  {
    name: 'Cloudflare R2',
    options:
      env['SMOKE_R2_ENDPOINT'] &&
      env['SMOKE_R2_BUCKET'] &&
      env['SMOKE_R2_ACCESS_KEY_ID'] &&
      env['SMOKE_R2_SECRET_ACCESS_KEY']
        ? {
            bucket: env['SMOKE_R2_BUCKET'],
            endpoint: env['SMOKE_R2_ENDPOINT'],
            region: 'auto',
            credentials: {
              accessKeyId: env['SMOKE_R2_ACCESS_KEY_ID'],
              secretAccessKey: env['SMOKE_R2_SECRET_ACCESS_KEY'],
            },
          }
        : undefined,
  },
];

for (const { name, options } of targets) {
  describe.skipIf(!options)(`s3Files on ${name}`, () => {
    if (!options) return;
    // A prefix per run: the sweep test deletes every file of its prefix stored before its cutoff.
    const prefix = `askdare-smoke/${crypto.randomUUID()}/`;
    const files = () => s3Files({ ...options, prefix });
    fileStoreContract(`s3Files on ${name}`, files, { describe, it, expect, timeoutMs: 60_000 });

    it('diagnoses the bucket', async () => {
      const [check] = await files().diagnose();
      expect(check?.status, check?.title).toBe('ok');
    }, 60_000);
  });
}
