# @boldare/askdare-s3

A file store for [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare): visitors' attachments in your own private bucket on AWS S3, Cloudflare R2 or MinIO, instead of OpenAI Files.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-s3)

By default askdare uploads visitors' images and PDFs to OpenAI Files, which keeps them until they are deleted and isn't eligible for Zero Data Retention. With a file store, askdare keeps the bytes in your bucket and sends them inline with each model request, so nothing stays at OpenAI ([ADR-0037](https://github.com/boldare/askdare/blob/main/docs/adr/0037-file-store.md)). It needs a conversation store that replays, such as `postgresConversations()` from `@boldare/askdare-postgres`.

The add-on speaks the S3 API over `fetch` with its own small SigV4 signer. It has no dependencies; no AWS SDK.

## Install

```bash
npm install @boldare/askdare-s3
```

## Use

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { postgresConversations } from '@boldare/askdare-postgres';
import { s3Files } from '@boldare/askdare-s3';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  files: {
    store: s3Files({
      bucket: process.env.S3_BUCKET ?? '',
      region: process.env.S3_REGION,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
      },
    }),
    retentionDays: 30,
  },
});
```

Then check it with `npx @boldare/askdare doctor`: it writes, reads, lists and deletes one test file, and names the S3 error code and what to do if a step fails.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `bucket` | required | The bucket's name. It must exist; the add-on never creates or configures it. |
| `credentials` | required | `{ accessKeyId, secretAccessKey, sessionToken? }`, or a function that resolves them before each request ([IAM roles](#iam-roles-and-temporary-credentials)). |
| `region` | `us-east-1` | The bucket's region; every request is signed for it. `auto` on R2. |
| `endpoint` | AWS S3 in `region` | The S3 API's origin, with no path. R2: `https://<account ID>.r2.cloudflarestorage.com`. MinIO: its URL, such as `http://localhost:9000`. |
| `forcePathStyle` | `false` | `<endpoint>/<bucket>/<key>` URLs instead of `<bucket>.<endpoint host>/<key>`. MinIO usually needs `true`, and so do an endpoint on `localhost` or an IP address and a bucket name with dots over https. |
| `prefix` | `askdare-files/` | Put before every object key. Not empty; letters, digits, `.`, `_`, `-` and `/`. |

Every request has a 30-second timeout, and stops sooner when askdare aborts it (the visitor left, the turn timed out).

## What is stored, and what isn't

- **One object per file**, under `<prefix><id>`. The ID is 128 random bits (22 characters of letters, digits, `_` and `-`), chosen by the store: the key names no bot, visitor, conversation or file.
- **The bytes** in the object, **the type** in its `Content-Type`, and **the visitor's file name** in its metadata (`x-amz-meta-name`, percent-encoded, since S3 metadata is ASCII). The name is visible to anyone who can read the bucket's metadata, as the bytes are.
- **No public access:** askdare never builds a URL to an object or hands one to the browser. The bucket stays private, and it can sit on a network OpenAI can't reach.
- **Deletion:** a conversation's files are deleted with it (`DELETE <basePath>/conversation`, the admin console, `sweep()`), and `sweep()` also deletes every file older than `files.retentionDays`. It deletes only keys of askdare's shape directly under the prefix, never other objects, but give askdare a prefix of its own anyway.
- **Nothing in logs:** the add-on logs nothing. Its errors carry the operation, the HTTP status, S3's error code and request ID only: never a key, a file name, bytes or credentials.

## Set up the bucket

Whatever the provider, the bucket needs:
1. **No public access.**
2. **Server-side encryption** on.
3. **A lifecycle rule** that deletes objects under the prefix after the same number of days as `files.retentionDays`, as a backstop if `sweep()` stops running.
4. **No versioning**, or a lifecycle rule that also expires noncurrent versions: with versioning, a delete only hides a file, and its bytes stay.
5. **Credentials allowed four calls only:** `PutObject`, `GetObject` and `DeleteObject` (which `DeleteObjects` uses) on the prefix, and `ListBucket` on the bucket for that prefix.

### AWS S3

1. Create the bucket in your region. New buckets block public access and encrypt every object with SSE-S3 by default; keep both, or pick SSE-KMS with your own key (then also allow `kms:GenerateDataKey` and `kms:Decrypt` on it).
2. Add the lifecycle rule (Management → Create lifecycle rule): filter by the prefix `askdare-files/`, "Expire current versions of objects" after 30 days. S3 runs lifecycle rules once a day, so objects can live up to a day longer.
3. Create an IAM user or role for the app, with this policy (replace the bucket name and prefix):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "AskdareFiles",
         "Effect": "Allow",
         "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::acme-askdare/askdare-files/*"
       },
       {
         "Sid": "AskdareSweep",
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": "arn:aws:s3:::acme-askdare",
         "Condition": { "StringLike": { "s3:prefix": ["askdare-files/*"] } }
       }
     ]
   }
   ```

   `s3:ListBucket` is what `sweep()` needs, and without it S3 answers a deleted file with `AccessDenied` rather than "not found", which would break a conversation whose file has expired. `doctor` checks both.
4. Pass `bucket`, `region` and the credentials. On Vercel, set them as environment variables (the secret as Sensitive).

### Cloudflare R2

1. Create the bucket (R2 → Create bucket). R2 buckets are private unless you connect a public domain or turn on the r2.dev URL: do neither. R2 encrypts every object at rest.
2. Add the lifecycle rule (the bucket's Settings → Object lifecycle rules): prefix `askdare-files/`, delete objects after 30 days.
3. Create an API token (R2 → Manage API tokens) with **Object Read & Write**, limited to this bucket. Use its access key ID and secret access key.
4. Configure:

   ```ts
   s3Files({
     bucket: 'acme-askdare',
     endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
     region: 'auto',
     credentials: {
       accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
       secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
     },
   });
   ```

   For a bucket with a jurisdiction (such as the EU), the endpoint is `https://<account ID>.eu.r2.cloudflarestorage.com`.

### MinIO

MinIO uses path-style URLs:

```ts
s3Files({
  bucket: 'askdare',
  endpoint: 'https://minio.internal.example.com',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY ?? '',
    secretAccessKey: process.env.MINIO_SECRET_KEY ?? '',
  },
});
```

With the MinIO client (`mc`), for an alias `local`:

```bash
mc mb local/askdare
mc encrypt set sse-s3 local/askdare          # needs a KMS configured on the server
mc ilm rule add --prefix askdare-files/ --expire-days 30 local/askdare
```

Then create a user with a policy like the AWS one above (`arn:aws:s3:::askdare/askdare-files/*`), and use its keys, not the root user's. Use `https` for anything but a local test server: over `http`, the requests are signed, but the files travel unencrypted.

### IAM roles and temporary credentials

`credentials` can be a function. askdare calls it before each request, so it can hand out credentials that rotate, such as an IAM role's on AWS (ECS, EKS, Lambda, EC2). The AWS SDK's providers fit and cache by themselves:

```ts
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

s3Files({ bucket: 'acme-askdare', region: 'eu-central-1', credentials: fromNodeProviderChain() });
```

The add-on doesn't depend on the AWS SDK; install `@aws-sdk/credential-providers` yourself if you use it. A function you write should cache its result and refresh it before it expires, since it runs on every request.

## Tests

The add-on passes `fileStoreContract` from `@boldare/askdare/testing`: in CI against MinIO, and before each release against AWS S3 and R2. Running your own S3-compatible server? Run the same suite against it, with a bucket or prefix of its own:

```ts
import { s3Files } from '@boldare/askdare-s3';
import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';

fileStoreContract('my S3', () => s3Files({ /* … */, prefix: `test/${crypto.randomUUID()}/` }), {
  describe,
  it,
  expect,
  timeoutMs: 30_000,
});
```

To run this package's own tests against MinIO, start it with the `docker-compose.yml` in this folder (port 54390) and set `ASKDARE_S3_TEST_ENDPOINT`:

```bash
docker compose -f packages/askdare-s3/docker-compose.yml up -d --wait
ASKDARE_S3_TEST_ENDPOINT=http://127.0.0.1:54390 pnpm test packages/askdare-s3
```
