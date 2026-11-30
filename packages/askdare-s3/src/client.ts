// The four S3 calls askdare needs, over fetch, signed with SigV4. One client for AWS S3,
// Cloudflare R2, MinIO and other S3-compatible servers.
import { sha256Hex, signRequest, uriEncode } from './sigv4';

/** Keys for the bucket: an access key and its secret, and a session token for temporary ones. */
export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** For temporary credentials, such as an IAM role's. */
  readonly sessionToken?: string | undefined;
}

/** Credentials, or a function that resolves them before each request, such as the AWS SDK's providers. */
export type S3CredentialsInput = S3Credentials | (() => S3Credentials | Promise<S3Credentials>);

export interface ClientConfig {
  readonly bucket: string;
  /** The endpoint's origin, such as `https://s3.eu-central-1.amazonaws.com`. */
  readonly endpoint: URL;
  readonly region: string;
  /** `<endpoint>/<bucket>/<key>` instead of `<bucket>.<endpoint host>/<key>`. */
  readonly pathStyle: boolean;
  readonly credentials: S3CredentialsInput;
}

export type S3Operation = 'PutObject' | 'GetObject' | 'DeleteObjects' | 'ListObjectsV2';

export interface S3Request {
  readonly operation: S3Operation;
  readonly method: 'GET' | 'PUT' | 'POST';
  /** The object key; none for the bucket's own calls. */
  readonly key?: string | undefined;
  /** Query parameters, unencoded. */
  readonly query?: readonly (readonly [string, string])[] | undefined;
  /** Lower-case header names. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: Uint8Array | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** A bound for every call (typescript-conventions: every network await has one). */
const REQUEST_TIMEOUT_MS = 30_000;
/** S3 error codes are letters, digits and dots; anything else is not repeated in messages. */
const ERROR_CODE = /^[A-Za-z0-9.]{1,64}$/;
const REQUEST_ID = /^[A-Za-z0-9+/=_-]{1,128}$/;

/**
 * A failed S3 call. Its message holds the operation, the HTTP status, S3's error code and request
 * ID only: never a key, a file name, bytes, credentials or a signature (ADR-0004).
 */
export class S3Error extends Error {
  readonly operation: S3Operation;
  /** S3's error code, such as `AccessDenied`, or `network`, `timeout` and `aborted`. */
  readonly code: string;
  readonly status: number | undefined;

  constructor(
    operation: S3Operation,
    code: string,
    status?: number,
    requestId?: string | null,
    /** Counts only, such as "1 of 2 not deleted". */
    detail?: string,
  ) {
    const http = status === undefined ? '' : ` HTTP ${status}`;
    const id = requestId && REQUEST_ID.test(requestId) ? ` (request ID ${requestId})` : '';
    super(`[askdare-s3] ${operation} failed:${http} ${code}${detail ? `, ${detail}` : ''}${id}.`);
    this.name = 'S3Error';
    this.operation = operation;
    this.code = code;
    this.status = status;
  }
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Text with XML's entities resolved. */
export const xmlDecode = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, entity: string) => {
    if (entity.startsWith('#x')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity] ?? whole;
  });

/** Text for an XML element. */
export const xmlEncode = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

/** The inner XML of every `<tag>…</tag>`. S3's responses don't nest a tag inside itself. */
export const xmlBlocks = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(
    (match) => match[1] ?? '',
  );

/** The decoded text of the first `<tag>…</tag>`, or undefined. */
export const xmlText = (xml: string, tag: string): string | undefined => {
  const [inner] = xmlBlocks(xml, tag);
  return inner === undefined ? undefined : xmlDecode(inner);
};

/** S3's error code from an error body, or the status when the body has none (HEAD, proxies). */
export const errorCode = (body: string, status: number): string => {
  const code = xmlText(body, 'Code');
  return code && ERROR_CODE.test(code) ? code : `HTTP${status}`;
};

const resolveCredentials = async (input: S3CredentialsInput): Promise<S3Credentials> => {
  const credentials = typeof input === 'function' ? await input() : input;
  if (
    typeof credentials?.accessKeyId !== 'string' ||
    typeof credentials.secretAccessKey !== 'string' ||
    credentials.accessKeyId === '' ||
    credentials.secretAccessKey === ''
  ) {
    throw new Error('[askdare-s3] The credentials need an accessKeyId and a secretAccessKey.');
  }
  return credentials;
};

/** A client for one bucket. `send` resolves to the response, whatever its status. */
export function createClient(config: ClientConfig): {
  send(request: S3Request): Promise<Response>;
} {
  const { endpoint, bucket } = config;
  const bucketPath = config.pathStyle ? `/${uriEncode(bucket)}` : '';
  const origin = config.pathStyle
    ? endpoint.origin
    : `${endpoint.protocol}//${bucket}.${endpoint.host}`;

  return {
    async send(request) {
      const credentials = await resolveCredentials(config.credentials);
      const key = request.key === undefined ? '' : request.key.split('/').map(uriEncode).join('/');
      const path = `${bucketPath}/${key}`;
      const query = (request.query ?? [])
        .map(([name, value]) => `${uriEncode(name)}=${uriEncode(value)}`)
        .join('&');
      const url = new URL(`${origin}${path}${query ? `?${query}` : ''}`);
      const body = request.body;
      const headers = signRequest({
        method: request.method,
        url,
        headers: request.headers ?? {},
        payloadHash: sha256Hex(body ?? ''),
        region: config.region,
        credentials,
        now: new Date(),
      });
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
      try {
        return await fetch(url, {
          method: request.method,
          headers,
          // A fresh copy: fetch accepts any ArrayBufferView, but its types want an ArrayBuffer.
          ...(body ? { body: new Uint8Array(body) } : {}),
          signal,
          redirect: 'error',
        });
      } catch {
        if (request.signal?.aborted) throw request.signal.reason;
        // Network errors can name the host; keep their kind only.
        throw new S3Error(request.operation, timeout.aborted ? 'timeout' : 'network');
      }
    },
  };
}

/**
 * Reads a response's body under the request's signal: the caller's abort rethrows its reason, and
 * the timeout or a dropped connection becomes an `S3Error`, as they do before the headers arrive.
 */
export async function readBody<T>(
  operation: S3Operation,
  signal: AbortSignal | undefined,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    throw new S3Error(operation, timedOut ? 'timeout' : 'network');
  }
}

/** Throws an `S3Error` for a response that isn't 2xx, after reading its body for the code. */
export async function ensureOk(operation: S3Operation, response: Response): Promise<void> {
  if (response.ok) return;
  throw new S3Error(
    operation,
    errorCode(await response.text().catch(() => ''), response.status),
    response.status,
    response.headers.get('x-amz-request-id'),
  );
}
