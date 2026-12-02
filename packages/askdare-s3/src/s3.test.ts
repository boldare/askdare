import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { s3Files } from './store';

// Against a real S3-compatible server: the CI service, or the docker-compose.yml next to
// package.json. Without it the tests skip locally; in CI they must run.
const env = process.env;
const endpoint = env['ASKDARE_S3_TEST_ENDPOINT'];
if (!endpoint && env['CI']) {
  throw new Error('ASKDARE_S3_TEST_ENDPOINT is not set; CI must run the S3 tests.');
}
const bucket = env['ASKDARE_S3_TEST_BUCKET'] ?? 'askdare-test';
const credentials = {
  accessKeyId: env['ASKDARE_S3_TEST_ACCESS_KEY_ID'] ?? 'askdare',
  secretAccessKey: env['ASKDARE_S3_TEST_SECRET_ACCESS_KEY'] ?? 'askdare-local-secret',
};
// A prefix per run: the sweep test deletes every file of its prefix stored before its cutoff.
const prefix = `askdare-test/${crypto.randomUUID()}/`;
const files = (options: Partial<Parameters<typeof s3Files>[0]> = {}) =>
  s3Files({ bucket, prefix, endpoint, credentials, forcePathStyle: true, ...options });

describe.skipIf(!endpoint)('s3Files against an S3-compatible server', () => {
  fileStoreContract('s3Files', () => files(), { describe, it, expect, timeoutMs: 30_000 });

  it('diagnoses a working bucket', async () => {
    expect(await files().diagnose()).toEqual([
      {
        status: 'ok',
        title: `S3 file store (bucket ${bucket}): wrote, read, listed and deleted a test file.`,
      },
    ]);
  });

  it('diagnoses a wrong secret and a missing bucket by their S3 codes', async () => {
    const [wrongSecret] = await files({
      credentials: async () => ({ ...credentials, secretAccessKey: 'not-the-secret' }),
    }).diagnose();
    expect(wrongSecret?.status).toBe('fail');
    expect(wrongSecret?.title).toContain('PutObject failed (SignatureDoesNotMatch)');
    expect(JSON.stringify(wrongSecret)).not.toContain('not-the-secret');

    const [missing] = await files({ bucket: 'askdare-no-such-bucket' }).diagnose();
    expect(missing?.title).toContain('(NoSuchBucket)');
    expect(missing?.fix).toContain('Create the bucket');
  });

  it('keeps a non-ASCII name and odd bytes across a round trip', async () => {
    const store = files();
    const name = 'Zażółć gęślą jaźń 👋 "quotes" & <tags> %20.pdf';
    const id = await store.put({
      bytes: Uint8Array.of(0, 13, 10, 255),
      mime: 'application/pdf',
      name,
    });
    try {
      const file = await store.get(id);
      expect(file?.name).toBe(name);
      expect([...(file?.bytes ?? [])]).toEqual([0, 13, 10, 255]);
    } finally {
      await store.delete([id]);
    }
  });
});
