import { createHmac, timingSafeEqual } from 'node:crypto';

/** Slack refuses nothing older; neither do we: five minutes either way (Slack's docs). */
export const SIGNATURE_WINDOW_S: number = 5 * 60;

const TIMESTAMP = /^\d{1,12}$/;
const SIGNATURE = /^v0=[0-9a-f]{64}$/;

/**
 * Checks Slack's request signature: `v0=` and the hex HMAC-SHA256 of `v0:<timestamp>:<raw body>`
 * with the signing secret, compared in constant time, and a timestamp within five minutes of
 * `nowMs`. The body is the raw bytes, before any parsing.
 */
export function verifySlackSignature(
  secret: string,
  timestamp: string | null,
  signature: string | null,
  body: Uint8Array,
  nowMs: number,
): boolean {
  if (timestamp === null || signature === null) return false;
  if (!TIMESTAMP.test(timestamp) || !SIGNATURE.test(signature)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > SIGNATURE_WINDOW_S) return false;
  const expected = Buffer.from(
    `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:`).update(body).digest('hex')}`,
    'utf8',
  );
  const given = Buffer.from(signature, 'utf8');
  // Both are `v0=` and 64 hex digits here, so the lengths match and the compare runs.
  return given.length === expected.length && timingSafeEqual(given, expected);
}
