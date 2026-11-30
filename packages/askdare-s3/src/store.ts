import { createHash, randomBytes } from 'node:crypto';
import type { FileStore, FileStoreCheck, StoredFile } from '@boldare/askdare';
import {
  createClient,
  ensureOk,
  errorCode,
  readBody,
  type S3CredentialsInput,
  S3Error,
  xmlBlocks,
  xmlEncode,
  xmlText,
} from './client';

export interface S3FilesOptions {
  /** The bucket's name. It must exist and stay private; askdare never creates or configures it. */
  readonly bucket: string;
  /**
   * Put before every object key: keys are `<prefix><id>`. Default `askdare-files/`. Not empty;
   * letters, digits, `.`, `_`, `-` and `/`. `sweep` deletes only keys of this shape directly under
   * it, so give askdare a prefix of its own.
   */
  readonly prefix?: string | undefined;
  /**
   * The S3 API's origin. Default AWS S3 in `region`. For Cloudflare R2,
   * `https://<account ID>.r2.cloudflarestorage.com`; for MinIO, its URL, such as
   * `http://localhost:9000`.
   */
  readonly endpoint?: string | undefined;
  /** The bucket's region, which signs every request. Default `us-east-1`; `auto` on R2. */
  readonly region?: string | undefined;
  /**
   * An access key and its secret, or a function that resolves them before each request, such as
   * an AWS SDK credential provider for an IAM role. Keep them in environment variables.
   */
  readonly credentials: S3CredentialsInput;
  /**
   * Path-style URLs (`<endpoint>/<bucket>/<key>`) instead of virtual-hosted ones
   * (`<bucket>.<endpoint host>/<key>`). Default false; MinIO usually needs true.
   */
  readonly forcePathStyle?: boolean | undefined;
}

/** What the store chooses: 128 random bits, base64url, 22 characters. */
const ID_SHAPE = /^[A-Za-z0-9_-]{22}$/;
const DEFAULT_PREFIX = 'askdare-files/';
/** Segments of letters, digits, `.`, `_` and `-`, each followed by `/`, then maybe one more. */
const PREFIX_SHAPE = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]*$/;
const MAX_PREFIX = 256;
// AWS's rules, which R2 and MinIO follow: 3 to 63 lower-case letters, digits, dots and hyphens.
const BUCKET_SHAPE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_SHAPE = /^[a-z0-9-]{1,32}$/;
/** DeleteObjects takes at most 1,000 keys a request. */
const DELETE_BATCH = 1_000;
const NAME_HEADER = 'x-amz-meta-name';
const XMLNS = 'http://s3.amazonaws.com/doc/2006-03-01/';

const newId = (): string => randomBytes(16).toString('base64url');

/**
 * The name as metadata: S3 sends user metadata in HTTP headers, so it must be ASCII. Percent
 * encoding keeps ASCII names readable in the bucket's console.
 */
export const encodeName = (name: string): string => encodeURIComponent(name);
export const decodeName = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Hosts with no subdomains for buckets: localhost, and IPv4 or IPv6 addresses. */
const isLocalOrIp = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname.startsWith('[') ||
  /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);

const fail = (message: string): never => {
  throw new Error(`[askdare-s3] ${message}`);
};

const parseEndpoint = (endpoint: string | undefined, region: string): URL => {
  if (endpoint === undefined) {
    if (region === 'auto') fail('Set endpoint for region "auto", such as your R2 endpoint.');
    return new URL(`https://s3.${region}.amazonaws.com`);
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return fail('endpoint must be a URL, such as https://s3.eu-central-1.amazonaws.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    fail('endpoint must be http or https.');
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    fail('endpoint must be an origin only: no path, query or credentials.');
  }
  return url;
};

/**
 * Visitors' attachments in your own S3 bucket (ADR-0037): AWS S3, Cloudflare R2, MinIO or another
 * S3-compatible server. Bytes go in the object, the type in its `Content-Type` and the name in its
 * metadata. Turn on the bucket's server-side encryption and add a lifecycle rule as old as
 * `files.retentionDays`; the README shows both and a least-privilege policy.
 *
 * ```ts
 * import { s3Files } from '@boldare/askdare-s3';
 *
 * const files = s3Files({
 *   bucket: 'acme-askdare',
 *   region: 'eu-central-1',
 *   credentials: {
 *     accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
 *     secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
 *   },
 * });
 * ```
 */
export function s3Files(
  options: S3FilesOptions,
): FileStore & Required<Pick<FileStore, 'sweep' | 'diagnose'>> {
  const { bucket } = options;
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const region = options.region ?? 'us-east-1';
  if (typeof bucket !== 'string' || !BUCKET_SHAPE.test(bucket) || bucket.includes('..')) {
    fail(
      'bucket must be a valid bucket name: 3 to 63 lower-case letters, digits, dots and hyphens.',
    );
  }
  if (
    prefix === '' ||
    prefix.length > MAX_PREFIX ||
    !PREFIX_SHAPE.test(prefix) ||
    prefix.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    fail(
      'prefix must not be empty, may hold letters, digits, ".", "_", "-" and "/", and no "." or ".." segments.',
    );
  }
  if (!REGION_SHAPE.test(region)) fail('region must look like eu-central-1, or auto on R2.');
  const endpoint = parseEndpoint(options.endpoint, region);
  const pathStyle = options.forcePathStyle ?? false;
  if (!pathStyle && isLocalOrIp(endpoint.hostname)) {
    // <bucket>.localhost or <bucket>.127.0.0.1 reaches nothing.
    fail('An endpoint on localhost or an IP address needs forcePathStyle: true.');
  }
  if (!pathStyle && endpoint.protocol === 'https:' && bucket.includes('.')) {
    // <a.b>.s3.amazonaws.com doesn't match the certificate's *.s3.amazonaws.com.
    fail('A bucket name with dots needs forcePathStyle: true over https.');
  }
  const client = createClient({
    bucket,
    endpoint,
    region,
    pathStyle,
    credentials: options.credentials,
  });
  const keyOf = (id: string): string => `${prefix}${id}`;

  /** Deletes up to 1,000 of our IDs in one request; resolves to how many S3 deleted. */
  const deleteBatch = async (ids: readonly string[], signal?: AbortSignal): Promise<number> => {
    const objects = ids.map((id) => `<Object><Key>${xmlEncode(keyOf(id))}</Key></Object>`);
    const body = new TextEncoder().encode(
      `<?xml version="1.0" encoding="UTF-8"?><Delete xmlns="${XMLNS}"><Quiet>true</Quiet>${objects.join('')}</Delete>`,
    );
    const response = await client.send({
      operation: 'DeleteObjects',
      method: 'POST',
      query: [['delete', '']],
      headers: {
        'content-type': 'application/xml',
        // S3 requires a checksum on DeleteObjects; MD5 is the one every S3-compatible server takes.
        // An integrity check here, not security: the request is signed with SHA-256.
        'content-md5': createHash('md5').update(body).digest('base64'),
      },
      body,
      signal,
    });
    await ensureOk('DeleteObjects', response);
    // Quiet mode lists only the keys S3 couldn't delete; a missing key counts as deleted.
    const errors = xmlBlocks(
      await readBody('DeleteObjects', signal, () => response.text()),
      'Error',
    );
    if (errors.length > 0) {
      throw new S3Error(
        'DeleteObjects',
        errorCode(errors[0] ?? '', 200),
        200,
        response.headers.get('x-amz-request-id'),
        `${errors.length} of ${ids.length} not deleted`,
      );
    }
    return ids.length;
  };

  /** One page of `ListObjectsV2` under the prefix: our IDs with their times. */
  const listPage = async (
    continuationToken: string | undefined,
    maxKeys: number,
    signal?: AbortSignal,
  ): Promise<{ files: { id: string; modified: number }[]; next: string | undefined }> => {
    const query: [string, string][] = [
      ['list-type', '2'],
      ['prefix', prefix],
      // Only keys directly under the prefix; IDs hold no "/".
      ['delimiter', '/'],
      ['encoding-type', 'url'],
      ['max-keys', String(maxKeys)],
    ];
    if (continuationToken !== undefined) query.push(['continuation-token', continuationToken]);
    const response = await client.send({
      operation: 'ListObjectsV2',
      method: 'GET',
      query,
      signal,
    });
    await ensureOk('ListObjectsV2', response);
    const xml = await readBody('ListObjectsV2', signal, () => response.text());
    const files: { id: string; modified: number }[] = [];
    for (const entry of xmlBlocks(xml, 'Contents')) {
      let key: string;
      try {
        key = decodeURIComponent(xmlText(entry, 'Key') ?? '');
      } catch {
        continue;
      }
      const id = key.slice(prefix.length);
      const modified = Date.parse(xmlText(entry, 'LastModified') ?? '');
      // Never another app's object: only keys askdare could have written.
      if (!key.startsWith(prefix) || !ID_SHAPE.test(id) || Number.isNaN(modified)) continue;
      files.push({ id, modified });
    }
    const truncated = xmlText(xml, 'IsTruncated') === 'true';
    return { files, next: truncated ? xmlText(xml, 'NextContinuationToken') : undefined };
  };

  const store: FileStore & Required<Pick<FileStore, 'sweep' | 'diagnose'>> = {
    async put(file, callOptions) {
      const id = newId();
      const response = await client.send({
        operation: 'PutObject',
        method: 'PUT',
        key: keyOf(id),
        headers: {
          'content-type': file.mime,
          [NAME_HEADER]: encodeName(file.name),
        },
        body: file.bytes,
        signal: callOptions?.signal,
      });
      await ensureOk('PutObject', response);
      // Read to the end, so the connection can be reused.
      await readBody('PutObject', callOptions?.signal, () => response.arrayBuffer());
      return id;
    },

    async get(id, callOptions): Promise<StoredFile | undefined> {
      // Never a key outside the prefix: an ID askdare didn't issue is simply not there.
      if (!ID_SHAPE.test(id)) return undefined;
      const response = await client.send({
        operation: 'GetObject',
        method: 'GET',
        key: keyOf(id),
        signal: callOptions?.signal,
      });
      if (response.status === 404) {
        const body = await response.text().catch(() => '');
        // A missing bucket is a misconfiguration, not a missing file.
        if (xmlText(body, 'Code') !== 'NoSuchBucket') return undefined;
        throw new S3Error(
          'GetObject',
          'NoSuchBucket',
          404,
          response.headers.get('x-amz-request-id'),
        );
      }
      await ensureOk('GetObject', response);
      const bytes = new Uint8Array(
        await readBody('GetObject', callOptions?.signal, () => response.arrayBuffer()),
      );
      const storedAt = new Date(response.headers.get('last-modified') ?? '');
      if (Number.isNaN(storedAt.getTime())) throw new S3Error('GetObject', 'NoLastModified');
      return {
        bytes,
        mime: response.headers.get('content-type') ?? 'application/octet-stream',
        name: decodeName(response.headers.get(NAME_HEADER) ?? ''),
        storedAt,
      };
    },

    async delete(ids, callOptions) {
      const ours = [...new Set(ids.filter((id) => ID_SHAPE.test(id)))];
      for (let start = 0; start < ours.length; start += DELETE_BATCH) {
        callOptions?.signal?.throwIfAborted();
        await deleteBatch(ours.slice(start, start + DELETE_BATCH), callOptions?.signal);
      }
    },

    async sweep(before, limit, callOptions) {
      const signal = callOptions?.signal;
      const cutoff = before.getTime();
      const max = Math.floor(limit);
      let deleted = 0;
      let token: string | undefined;
      while (deleted < max) {
        signal?.throwIfAborted();
        const page = await listPage(token, DELETE_BATCH, signal);
        const old = page.files
          .filter((file) => file.modified < cutoff)
          .slice(0, max - deleted)
          .map((file) => file.id);
        if (old.length > 0) {
          signal?.throwIfAborted();
          deleted += await deleteBatch(old, signal);
        }
        // The end, or a server that would send the same page forever.
        if (page.next === undefined || page.next === token) break;
        token = page.next;
      }
      return deleted;
    },

    async diagnose(callOptions) {
      const signal = callOptions?.signal;
      const where = `S3 file store (bucket ${bucket})`;
      const probe = Uint8Array.of(0x61, 0x73, 0x6b, 0x64, 0x61, 0x72, 0x65, 0xff);
      let id: string | undefined;
      try {
        id = await store.put(
          { bytes: probe, mime: 'application/octet-stream', name: 'askdare-doctor' },
          { signal },
        );
        const read = await store.get(id, { signal });
        if (
          !read ||
          read.bytes.length !== probe.length ||
          read.bytes.some((b, i) => b !== probe[i])
        ) {
          return [
            {
              status: 'fail',
              title: `${where}: a test file came back different from what was written.`,
              fix: 'Check that endpoint points at an S3-compatible server and nothing rewrites objects in between.',
            },
          ];
        }
        await store.delete([id], { signal });
        const deleted = id;
        id = undefined;
        // A deleted file must read as gone. Without s3:ListBucket, S3 answers AccessDenied instead
        // of NoSuchKey, and a conversation whose file was swept would fail instead of going on.
        if ((await store.get(deleted, { signal })) !== undefined) {
          return [
            {
              status: 'fail',
              title: `${where}: a deleted test file could still be read.`,
              fix: 'Check that nothing in front of the bucket caches objects, and that versioning does not serve old versions.',
            },
          ];
        }
        // sweep lists the prefix: check that the policy allows it too.
        await listPage(undefined, 1, signal);
        return [{ status: 'ok', title: `${where}: wrote, read, listed and deleted a test file.` }];
      } catch (error) {
        if (signal?.aborted) throw error;
        return [checkFor(where, error)];
      } finally {
        if (id !== undefined) await store.delete([id]).catch(() => undefined);
      }
    },
  };
  return store;
}

const FIXES: Readonly<Record<string, string>> = {
  AccessDenied:
    'Allow s3:PutObject, s3:GetObject and s3:DeleteObject on the prefix, and s3:ListBucket on the bucket, for these credentials (see the README for a policy). Without s3:ListBucket, S3 answers a missing file with AccessDenied.',
  NoSuchBucket: 'Create the bucket, or check bucket, region and endpoint.',
  InvalidAccessKeyId: 'Check the access key ID: the server does not know it.',
  SignatureDoesNotMatch: 'Check the secret access key, and that region is the bucket region.',
  AuthorizationHeaderMalformed: 'Set region to the bucket region.',
  PermanentRedirect: 'Set region to the bucket region, or endpoint to its regional endpoint.',
  RequestTimeTooSkewed: "Sync this server's clock: S3 refuses requests more than 15 minutes off.",
  ExpiredToken: 'The session token expired: pass credentials as a function that refreshes them.',
  network: 'Check endpoint, and that this server can reach it.',
  timeout: 'The server did not answer in 30 seconds. Check endpoint and the network.',
};

/** A failed check with S3's error code and what to do about it; never the error's own message. */
const checkFor = (where: string, error: unknown): FileStoreCheck => {
  if (error instanceof S3Error) {
    return {
      status: 'fail',
      title: `${where}: ${error.operation} failed (${error.code}).`,
      fix: FIXES[error.code] ?? 'Check bucket, region, endpoint and credentials.',
    };
  }
  // Our own configuration errors carry no secrets; others are not repeated.
  const own = error instanceof Error && error.message.startsWith('[askdare-s3] ');
  return {
    status: 'fail',
    title: `${where}: ${own ? (error as Error).message.slice(13) : 'the check failed.'}`,
    fix: 'Check the credentials you pass to s3Files.',
  };
};
