import { createHash } from 'node:crypto';
import { fileStoreContract } from '@boldare/askdare/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeName, encodeName, s3Files } from './store';

interface FakeObject {
  bytes: Uint8Array;
  type: string;
  name: string | null;
  modified: Date;
}
interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  body: Uint8Array;
}

/**
 * Just enough of S3 for the store, path-style on http://s3.test/<bucket>: PutObject, GetObject,
 * DeleteObjects and ListObjectsV2 (prefix, delimiter "/", max-keys, continuation, url encoding).
 */
const fakeS3 = (bucket = 'files') => {
  const objects = new Map<string, FakeObject>();
  const sent: Sent[] = [];
  const xml = (status: number, body: string) =>
    new Response(body, {
      status,
      headers: { 'content-type': 'application/xml', 'x-amz-request-id': 'REQ123' },
    });
  const error = (status: number, code: string) =>
    xml(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>m</Message></Error>`);
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array();
    sent.push({ method: init?.method ?? 'GET', url, headers, body });
    if (!headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 '))
      return error(403, 'AccessDenied');
    const [, first, ...rest] = url.pathname.split('/');
    if (first !== bucket) return error(404, 'NoSuchBucket');
    const key = rest.map(decodeURIComponent).join('/');
    if (init?.method === 'PUT') {
      objects.set(key, {
        bytes: new Uint8Array(body),
        type: headers.get('content-type') ?? 'binary/octet-stream',
        name: headers.get('x-amz-meta-name'),
        modified: new Date(),
      });
      return new Response(null, { status: 200 });
    }
    if (init?.method === 'POST' && url.searchParams.has('delete')) {
      const md5 = createHash('md5').update(body).digest('base64');
      if (headers.get('content-md5') !== md5) return error(400, 'BadDigest');
      const text = new TextDecoder().decode(body);
      for (const match of text.matchAll(/<Key>(.*?)<\/Key>/g)) objects.delete(match[1] ?? '');
      return xml(200, '<?xml version="1.0"?><DeleteResult></DeleteResult>');
    }
    if (url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const max = Number(url.searchParams.get('max-keys') ?? 1000);
      const after = url.searchParams.get('continuation-token') ?? '';
      const keys = [...objects.keys()]
        .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/') && k > after)
        .sort();
      const page = keys.slice(0, max);
      const truncated = keys.length > max;
      const contents = page
        .map(
          (k) =>
            `<Contents><Key>${encodeURIComponent(k)}</Key><LastModified>${objects.get(k)?.modified.toISOString()}</LastModified></Contents>`,
        )
        .join('');
      return xml(
        200,
        `<?xml version="1.0"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${contents}${truncated ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ''}</ListBucketResult>`,
      );
    }
    const object = objects.get(key);
    if (!object) return error(404, 'NoSuchKey');
    return new Response(new Uint8Array(object.bytes), {
      status: 200,
      headers: {
        'content-type': object.type,
        'last-modified': object.modified.toUTCString(),
        ...(object.name === null ? {} : { 'x-amz-meta-name': object.name }),
      },
    });
  });
  return { objects, sent, fetch };
};

const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret-example' };
const options = {
  bucket: 'files',
  endpoint: 'http://s3.test',
  forcePathStyle: true,
  credentials,
} as const;
// An endpoint with credentials in it, built at run time: a literal one reads as a leaked secret
// to the CI secret scan.
const withCredentials = (() => {
  const url = new URL('https://s3.test');
  url.username = 'user';
  url.password = 'pass';
  return url.href;
})();
const pdf = (name = 'report.pdf') => ({
  bytes: Uint8Array.of(1, 2, 3),
  mime: 'application/pdf',
  name,
});
const failure = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error('It did not fail.');
};

let s3: ReturnType<typeof fakeS3>;
beforeEach(() => {
  s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// The whole suite against the fake, on every run; s3.test.ts runs it against MinIO.
fileStoreContract('s3Files on a fake S3', () => s3Files(options), {
  describe,
  it,
  expect,
  sweepGapMs: 20,
});

describe('s3Files', () => {
  it('keeps objects under the prefix, the type as Content-Type and the name as ASCII metadata', async () => {
    const store = s3Files({ ...options, prefix: 'tenant/askdare/' });
    const name = 'Faktura – zażółć 👋.pdf';
    const id = await store.put(pdf(name));
    const [put] = s3.sent;
    expect(put?.url.pathname).toBe(`/files/tenant/askdare/${id}`);
    expect(put?.headers.get('content-type')).toBe('application/pdf');
    const header = put?.headers.get('x-amz-meta-name') ?? '';
    expect(/^[\x20-\x7e]+$/.test(header)).toBe(true);
    expect(header).toBe(encodeName(name));
    // The name is signed with the rest, so nobody can change it in transit.
    expect(put?.headers.get('authorization')).toContain('x-amz-meta-name');
    expect((await store.get(id))?.name).toBe(name);
  });

  it('encodes names reversibly and reads names it did not write as they are', () => {
    for (const name of ['plain.png', 'a b+c%20.pdf', 'ąę "x" <y> & z.pdf', '日本語.pdf', '']) {
      expect(decodeName(encodeName(name))).toBe(name);
    }
    expect(decodeName('100%')).toBe('100%');
  });

  it('defaults to the askdare-files/ prefix and virtual-hosted AWS URLs in us-east-1', async () => {
    const store = s3Files({ bucket: 'acme-files', credentials });
    await failure(store.put(pdf()));
    const [put] = s3.sent;
    expect(put?.url.origin).toBe('https://acme-files.s3.us-east-1.amazonaws.com');
    expect(put?.url.pathname.startsWith('/askdare-files/')).toBe(true);
    expect(put?.headers.get('authorization')).toContain('/us-east-1/s3/aws4_request');
  });

  it('deletes in batches of up to 1,000 keys, deduplicated, skipping IDs it never issues', async () => {
    const store = s3Files(options);
    const ids = Array.from({ length: 2_500 }, (_, index) => `id${String(index).padStart(20, '0')}`);
    await store.delete([...ids, ids[0] ?? '', '../../etc/passwd', 'short', `${'a'.repeat(22)}/x`]);
    const batches = s3.sent.map((request) => new TextDecoder().decode(request.body));
    expect(s3.sent.map((request) => request.method)).toEqual(['POST', 'POST', 'POST']);
    expect(batches.map((body) => body.match(/<Key>/g)?.length)).toEqual([1_000, 1_000, 500]);
    expect(batches.join('')).not.toContain('passwd');
    expect(batches[0]).toContain('<Quiet>true</Quiet>');
    expect(batches[0]).toContain(`<Key>askdare-files/${ids[0]}</Key>`);
  });

  it('sends nothing for no IDs, or only IDs it never issues', async () => {
    const store = s3Files(options);
    await store.delete([]);
    await store.delete(['not an id', '../x']);
    expect(await store.get('../../secret')).toBe(undefined);
    expect(s3.sent).toEqual([]);
  });

  it('throws when S3 reports keys it could not delete', async () => {
    s3.fetch.mockResolvedValueOnce(
      new Response(
        '<DeleteResult><Error><Key>askdare-files/x</Key><Code>AccessDenied</Code></Error></DeleteResult>',
        { status: 200 },
      ),
    );
    const error = await failure(s3Files(options).delete(['a'.repeat(22), 'b'.repeat(22)]));
    expect(error.message).toBe(
      '[askdare-s3] DeleteObjects failed: HTTP 200 AccessDenied, 1 of 2 not deleted.',
    );
  });

  it('sweeps only its own keys directly under the prefix, page by page, up to the limit', async () => {
    const store = s3Files(options);
    const old = new Date(Date.now() - 86_400_000);
    const ours = Array.from({ length: 5 }, (_, index) => `${'o'.repeat(21)}${index}`);
    for (const id of ours)
      s3.objects.set(`askdare-files/${id}`, {
        bytes: new Uint8Array(),
        type: 'a/b',
        name: null,
        modified: old,
      });
    // Old, but not askdare's: another shape, nested, or outside the prefix.
    for (const key of [
      'askdare-files/notes.txt',
      `askdare-files/sub/${'s'.repeat(22)}`,
      `other/${'x'.repeat(22)}`,
    ]) {
      s3.objects.set(key, { bytes: new Uint8Array(), type: 'a/b', name: null, modified: old });
    }
    const recent = await store.put(pdf());
    s3.sent.length = 0;
    const cutoff = new Date(Date.now() - 60_000);

    expect(await store.sweep(cutoff, 3)).toBe(3);
    expect(await store.sweep(cutoff, 100)).toBe(2);
    expect(await store.sweep(cutoff, 100)).toBe(0);
    expect([...s3.objects.keys()].sort()).toEqual(
      [
        'askdare-files/notes.txt',
        `askdare-files/${recent}`,
        `askdare-files/sub/${'s'.repeat(22)}`,
        `other/${'x'.repeat(22)}`,
      ].sort(),
    );
    const list = s3.sent.find((request) => request.method === 'GET');
    expect(list?.url.searchParams.get('prefix')).toBe('askdare-files/');
    expect(list?.url.searchParams.get('delimiter')).toBe('/');
    expect(list?.url.searchParams.get('encoding-type')).toBe('url');
  });

  it('follows continuation tokens across pages', async () => {
    const store = s3Files(options);
    const old = new Date(Date.now() - 86_400_000);
    for (let index = 0; index < 1_005; index += 1) {
      s3.objects.set(`askdare-files/${String(index).padStart(22, '0')}`, {
        bytes: new Uint8Array(),
        type: 'a/b',
        name: null,
        modified: old,
      });
    }
    expect(await store.sweep(new Date(), 2_000)).toBe(1_005);
    expect(s3.objects.size).toBe(0);
    expect(s3.sent.some((request) => request.url.searchParams.has('continuation-token'))).toBe(
      true,
    );
  });

  it('stops at a page that repeats its continuation token', async () => {
    const page = (token: string) =>
      new Response(
        `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>${token}</NextContinuationToken></ListBucketResult>`,
      );
    s3.fetch.mockImplementation(async () => page('same'));
    expect(await s3Files(options).sweep(new Date(), 10)).toBe(0);
    expect(s3.fetch).toHaveBeenCalledTimes(2);
  });

  it('stops a sweep when its signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(
      s3Files(options).sweep(new Date(), 10, { signal: controller.signal }),
    ).rejects.toThrow('stop');
    expect(s3.sent).toEqual([]);
  });

  it('answers a missing object with undefined, and a missing bucket with an error', async () => {
    expect(await s3Files(options).get('a'.repeat(22))).toBe(undefined);
    const error = await failure(s3Files({ ...options, bucket: 'other' }).get('a'.repeat(22)));
    expect(error.message).toBe(
      '[askdare-s3] GetObject failed: HTTP 404 NoSuchBucket (request ID REQ123).',
    );
  });

  it("puts only the operation, status, S3's code and request ID in errors: no key, name or secret", async () => {
    s3.fetch.mockResolvedValueOnce(
      new Response(
        '<Error><Code>AccessDenied</Code><Message>Access to askdare-files/x denied</Message></Error>',
        {
          status: 403,
          headers: { 'x-amz-request-id': 'ABC' },
        },
      ),
    );
    const error = await failure(s3Files(options).put(pdf('secret-name.pdf')));
    expect(error.message).toBe(
      '[askdare-s3] PutObject failed: HTTP 403 AccessDenied (request ID ABC).',
    );
    s3.fetch.mockResolvedValueOnce(
      new Response('<Error><Code>Bad code <script></Code></Error>', { status: 400 }),
    );
    expect((await failure(s3Files(options).put(pdf()))).message).toBe(
      '[askdare-s3] PutObject failed: HTTP 400 HTTP400.',
    );
    s3.fetch.mockRejectedValueOnce(
      new TypeError('fetch failed: getaddrinfo ENOTFOUND internal-host.corp'),
    );
    expect((await failure(s3Files(options).put(pdf()))).message).toBe(
      '[askdare-s3] PutObject failed: network.',
    );
  });

  it('passes the caller abort through as it is', async () => {
    const controller = new AbortController();
    s3.fetch.mockImplementationOnce(async () => {
      controller.abort(new Error('visitor left'));
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(s3Files(options).put(pdf(), { signal: controller.signal })).rejects.toThrow(
      'visitor left',
    );
  });

  it('turns a timeout or a dropped connection while reading the body into an S3Error', async () => {
    const id = 'a'.repeat(22);
    const failing = (error: unknown) =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(error);
          },
        }),
        { status: 200, headers: { 'last-modified': new Date().toUTCString() } },
      );
    s3.fetch.mockResolvedValueOnce(failing(new DOMException('slow', 'TimeoutError')));
    expect((await failure(s3Files(options).get(id))).message).toBe(
      '[askdare-s3] GetObject failed: timeout.',
    );
    s3.fetch.mockResolvedValueOnce(failing(new TypeError('terminated')));
    expect((await failure(s3Files(options).get(id))).message).toBe(
      '[askdare-s3] GetObject failed: network.',
    );
    const controller = new AbortController();
    s3.fetch.mockImplementationOnce(async () => {
      controller.abort(new Error('visitor left'));
      return failing(new DOMException('aborted', 'AbortError'));
    });
    await expect(s3Files(options).get(id, { signal: controller.signal })).rejects.toThrow(
      'visitor left',
    );
  });

  it('resolves credentials before each request, with a session token', async () => {
    let calls = 0;
    const store = s3Files({
      ...options,
      credentials: async () => {
        calls += 1;
        return { ...credentials, sessionToken: `token-${calls}` };
      },
    });
    const id = await store.put(pdf());
    await store.get(id);
    expect(calls).toBe(2);
    expect(s3.sent.map((request) => request.headers.get('x-amz-security-token'))).toEqual([
      'token-1',
      'token-2',
    ]);
  });

  it('refuses credentials without a key or secret, without sending anything', async () => {
    const store = s3Files({ ...options, credentials: { accessKeyId: '', secretAccessKey: '' } });
    expect((await failure(store.put(pdf()))).message).toBe(
      '[askdare-s3] The credentials need an accessKeyId and a secretAccessKey.',
    );
    expect(s3.sent).toEqual([]);
  });

  it('refuses a configuration it cannot use safely', () => {
    const bad = [
      { bucket: 'Bad_Bucket' },
      { bucket: 'ab' },
      { prefix: '' },
      { endpoint: 'http://localhost:9000', forcePathStyle: false },
      { endpoint: 'http://127.0.0.1:9000', forcePathStyle: false },
      { endpoint: 'http://[::1]:9000', forcePathStyle: false },
      { prefix: '../escape/' },
      { prefix: 'a/./b/' },
      { prefix: 'has space/' },
      { prefix: 'x'.repeat(257) },
      { region: 'EU Central' },
      { region: 'auto', endpoint: undefined },
      { endpoint: 'ftp://s3.test' },
      { endpoint: 'http://s3.test/base' },
      { endpoint: withCredentials },
      { endpoint: 'not a url' },
      { bucket: 'with.dots', endpoint: 'https://s3.test', forcePathStyle: false },
    ];
    for (const change of bad)
      expect(() => s3Files({ ...options, ...change })).toThrow(/^\[askdare-s3\] /);
    expect(() =>
      s3Files({ ...options, bucket: 'with.dots', endpoint: 'https://s3.test' }),
    ).not.toThrow();
  });

  it('diagnoses by writing, reading, listing and deleting one test file', async () => {
    expect(await s3Files(options).diagnose()).toEqual([
      {
        status: 'ok',
        title: 'S3 file store (bucket files): wrote, read, listed and deleted a test file.',
      },
    ]);
    expect(s3.sent.map((request) => request.method)).toEqual(['PUT', 'GET', 'POST', 'GET', 'GET']);
    expect(s3.objects.size).toBe(0);
  });

  it('diagnoses a policy without s3:ListBucket, where a missing file reads as AccessDenied', async () => {
    const store = s3Files(options);
    const passthrough = fakeS3().fetch;
    let gets = 0;
    s3.fetch.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') === 'GET') gets += 1;
      if ((init?.method ?? 'GET') === 'GET' && gets === 2) {
        return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
      }
      return passthrough(input, init);
    });
    const [check] = await store.diagnose();
    expect(check?.title).toBe('S3 file store (bucket files): GetObject failed (AccessDenied).');
    expect(check?.fix).toContain(
      'Without s3:ListBucket, S3 answers a missing file with AccessDenied.',
    );
  });

  it('diagnoses a failure with its S3 code and a fix, and cleans up', async () => {
    const store = s3Files(options);
    const passthrough = fakeS3().fetch;
    s3.fetch.mockImplementation(async (input, init) => {
      if (new URL(String(input)).searchParams.get('list-type') === '2') {
        return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
      }
      return passthrough(input, init);
    });
    const [check] = await store.diagnose();
    expect(check).toEqual({
      status: 'fail',
      title: 'S3 file store (bucket files): ListObjectsV2 failed (AccessDenied).',
      fix: expect.stringContaining('s3:ListBucket'),
    });
    expect(passthrough.mock.calls.map(([, init]) => init?.method)).toEqual([
      'PUT',
      'GET',
      'POST',
      'GET',
    ]);
  });
});
