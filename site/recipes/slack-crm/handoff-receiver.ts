// In your app: app/api/handoff/route.ts, the URL HANDOFF_WEBHOOK_URL points to.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ChatHandoffReport } from '@boldare/askdare/next';
import { handoffMessage, postToSlack } from './slack';

/** Checks the Standard Webhooks signature `webhookHandoff` adds (docs/handoff.md#webhook). */
const verified = (headers: Headers, body: string): boolean => {
  const id = headers.get('webhook-id') ?? '';
  const timestamp = headers.get('webhook-timestamp') ?? '';
  const signatures = headers.get('webhook-signature') ?? '';
  const secret = (process.env.HANDOFF_WEBHOOK_SECRET ?? '').replace(/^whsec_/, '');
  const expected = createHmac('sha256', Buffer.from(secret, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest();
  const valid = signatures.split(' ').some((entry) => {
    const [version, signature = ''] = entry.split(',');
    const given = Buffer.from(signature, 'base64');
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
  });
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 5 * 60;
  return secret !== '' && valid && fresh;
};

/**
 * Reports already posted, by `webhook-id`: askdare retries once, and an attempt that timed out may
 * still have arrived. In memory here; with several instances, use your shared store.
 */
const seen = new Set<string>();

export async function POST(request: Request): Promise<Response> {
  const body = await request.text();
  if (!verified(request.headers, body)) return new Response(null, { status: 401 });
  const id = request.headers.get('webhook-id') ?? '';
  if (seen.has(id)) return new Response(null, { status: 204 });

  const report = JSON.parse(body) as ChatHandoffReport;
  try {
    // Within askdare's four seconds per attempt: Slack's webhook usually answers in well under one.
    await postToSlack(handoffMessage(report), AbortSignal.timeout(3000));
  } catch {
    // A 5xx makes askdare retry once, then tell the visitor (or save the form with onLead).
    // Log no report: it holds contact details.
    console.error('[handoff] Slack refused the message');
    return new Response(null, { status: 502 });
  }
  seen.add(id);
  return new Response(null, { status: 204 });
}
