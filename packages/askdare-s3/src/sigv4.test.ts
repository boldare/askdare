import { describe, expect, it } from 'vitest';
import { sha256Hex, signRequest, uriEncode } from './sigv4';

// The examples in AWS's "Signature calculations for the Authorization header":
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
const credentials = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};
const now = new Date('2013-05-24T00:00:00Z');
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const signature = (headers: Record<string, string>): string | undefined =>
  /Signature=([0-9a-f]{64})$/.exec(headers['authorization'] ?? '')?.[1];

describe('signRequest', () => {
  it("matches AWS's GET Object example", () => {
    const headers = signRequest({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: { range: 'bytes=0-9' },
      payloadHash: sha256Hex(''),
      region: 'us-east-1',
      credentials,
      now,
    });
    expect(headers['x-amz-content-sha256']).toBe(EMPTY);
    expect(headers['x-amz-date']).toBe('20130524T000000Z');
    expect(headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it("matches AWS's PUT Object example, with an encoded key and a body", () => {
    const body = 'Welcome to Amazon S3.';
    const headers = signRequest({
      method: 'PUT',
      url: new URL(`https://examplebucket.s3.amazonaws.com/${uriEncode('test$file.text')}`),
      headers: {
        date: 'Fri, 24 May 2013 00:00:00 GMT',
        'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      },
      payloadHash: sha256Hex(new TextEncoder().encode(body)),
      region: 'us-east-1',
      credentials,
      now,
    });
    expect(headers['x-amz-content-sha256']).toBe(
      '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    );
    expect(signature(headers)).toBe(
      '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  it("matches AWS's GET Bucket (list objects) example, with a query", () => {
    const headers = signRequest({
      method: 'GET',
      // Out of order on purpose: the canonical query is sorted.
      url: new URL('https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2'),
      headers: {},
      payloadHash: EMPTY,
      region: 'us-east-1',
      credentials,
      now,
    });
    expect(signature(headers)).toBe(
      '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
  });

  it('signs and sends a session token, and never the secret', () => {
    const headers = signRequest({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {},
      payloadHash: EMPTY,
      region: 'eu-central-1',
      credentials: { ...credentials, sessionToken: 'session/token+1' },
      now,
    });
    expect(headers['x-amz-security-token']).toBe('session/token+1');
    expect(headers['authorization']).toContain(
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,',
    );
    expect(headers['authorization']).toContain('/20130524/eu-central-1/s3/aws4_request');
    expect(JSON.stringify(headers)).not.toContain(credentials.secretAccessKey);
    // fetch sets Host from the URL.
    expect(headers['host']).toBe(undefined);
  });
});

describe('uriEncode', () => {
  it('keeps only unreserved characters and encodes the rest in upper case', () => {
    expect(uriEncode("aZ09-._~ !'()*/+=&ż")).toBe('aZ09-._~%20%21%27%28%29%2A%2F%2B%3D%26%C5%BC');
  });
});
