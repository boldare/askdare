// AWS Signature Version 4 for S3, header-signed, as AWS documents it:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
// Our own, not a dependency (ADR-0037, settled question 4): four calls need about 80 lines, and the
// code that holds the secret key stays reviewable here.
import { createHash, createHmac } from 'node:crypto';

/** Keys for one S3 request. The secret never leaves this module: only its signature does. */
export interface SigningCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Temporary credentials (an IAM role, STS) also carry a session token. */
  readonly sessionToken?: string | undefined;
}

export interface SignInput {
  readonly method: string;
  readonly url: URL;
  /** Every header to sign, lower-case names. `host`, `x-amz-date` and the payload hash are added. */
  readonly headers: Readonly<Record<string, string>>;
  /** Hex SHA-256 of the body, or of the empty string. */
  readonly payloadHash: string;
  readonly region: string;
  readonly credentials: SigningCredentials;
  readonly now: Date;
}

/** Hex SHA-256 of a body, for `x-amz-content-sha256`. */
export const sha256Hex = (data: Uint8Array | string): string =>
  createHash('sha256').update(data).digest('hex');

const hmac = (key: Uint8Array | string, data: string): Buffer =>
  createHmac('sha256', key).update(data).digest();

/**
 * RFC 3986 encoding as SigV4 wants it: everything but `A-Z a-z 0-9 - . _ ~` as `%XX` in upper
 * case. `encodeURIComponent` leaves `! ' ( ) *` alone, so they are encoded here.
 */
export const uriEncode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** By code unit, as AWS sorts: encoded names are ASCII. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `20130524T000000Z` */
const amzDate = (now: Date): string => now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/**
 * The headers that sign one request: the given ones plus `x-amz-date`, `x-amz-content-sha256`,
 * `x-amz-security-token` (with a session token) and `authorization`. `host` is signed but not
 * returned, since fetch sets it from the URL. The URL's path and query must already be encoded
 * with `uriEncode`, as S3 signs them once-encoded.
 */
export function signRequest(input: SignInput): Record<string, string> {
  const { credentials, region } = input;
  const datetime = amzDate(input.now);
  const date = datetime.slice(0, 8);
  const headers: Record<string, string> = {
    ...input.headers,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': datetime,
  };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;

  const signed: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) signed[name.toLowerCase()] = value;
  signed['host'] = input.url.host;
  const names = Object.keys(signed).sort();
  const canonicalHeaders = names
    .map((name) => `${name}:${(signed[name] ?? '').trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const signedHeaders = names.join(';');
  // The query, sorted by name, then value; the URL holds it encoded already.
  const query = input.url.search
    .slice(1)
    .split('&')
    .filter((pair) => pair !== '')
    .map((pair): [string, string] => {
      const at = pair.indexOf('=');
      return at === -1 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
    })
    .sort(([a, x], [b, y]) => (a === b ? compare(x, y) : compare(a, b)))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const canonicalRequest = [
    input.method,
    input.url.pathname,
    query,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', datetime, scope, sha256Hex(canonicalRequest)].join(
    '\n',
  );
  const key = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  headers['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}
