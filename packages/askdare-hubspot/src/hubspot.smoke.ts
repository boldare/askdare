import type { ChatHandoffReport } from '@boldare/askdare/next';
import { afterAll, describe, expect, it } from 'vitest';
import type { HubSpotLegalBasis } from './contact-refusal';
import { hubspotHandoff } from './handoff';
import { HUBSPOT_API, HUBSPOT_API_VERSION } from './request';

// The transport against the maintainer's HubSpot developer test account, before a release: that
// unique values work on tickets and a repeat counts as delivered (ADR-0044, decision 9). It runs
// only with SMOKE_HUBSPOT_TOKEN (and optionally SMOKE_HUBSPOT_OWNER, and SMOKE_HUBSPOT_LEGAL_BASIS for an
// account with data privacy settings on) in .env.smoke.local
// (docs/live-testing.md). Each run creates and deletes one contact and one ticket:
//   pnpm smoke packages/askdare-hubspot
const token = process.env['SMOKE_HUBSPOT_TOKEN'];
const owner = process.env['SMOKE_HUBSPOT_OWNER'];
const legalBasis = process.env['SMOKE_HUBSPOT_LEGAL_BASIS'] as HubSpotLegalBasis | undefined;
const OBJECTS = `${HUBSPOT_API}/crm/objects/${HUBSPOT_API_VERSION}`;

describe.skipIf(!token)('hubspotHandoff against HubSpot', () => {
  const email = `askdare-smoke-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const report: ChatHandoffReport = {
    id: crypto.randomUUID(),
    bot: 'smoke',
    version: 'default',
    locale: 'en',
    createdAt: Date.now(),
    trigger: 'model',
    reason: 'cannot_help',
    visitor: 'v_smoke',
    conversationId: 'conv_smoke',
    available: true,
    contact: { email },
    summary: 'A smoke test of the HubSpot add-on.',
    transcript: [
      { role: 'user', text: 'Can a person help me?' },
      { role: 'assistant', text: 'I am asking one for you.' },
    ],
  };
  const headers = { authorization: `Bearer ${token ?? ''}`, accept: 'application/json' };
  const call = (path: string, method = 'GET'): Promise<Response> =>
    fetch(`${OBJECTS}${path}`, { method, headers, signal: AbortSignal.timeout(10_000) });

  afterAll(async () => {
    const ticket = await call(`/tickets/${report.id}?idProperty=askdare_handoff_id`);
    if (ticket.ok) {
      const { id } = (await ticket.json()) as { id: string };
      await call(`/tickets/${id}`, 'DELETE');
    }
    const contact = await call(`/contacts/${encodeURIComponent(email)}?idProperty=email`);
    if (contact.ok) {
      const { id } = (await contact.json()) as { id: string };
      await call(`/contacts/${id}`, 'DELETE');
    }
  }, 30_000);

  it('passes the checks of askdare doctor', async () => {
    expect(await hubspotHandoff({ token: token ?? '', owner: owner ?? '1' }).diagnose()).toEqual([
      expect.objectContaining({ status: 'ok' }),
      { status: 'ok', title: 'The ticket pipeline 0 has the status 1.' },
      expect.objectContaining({ status: 'ok' }),
    ]);
    const missing = { token: token ?? '', pipeline: '999999', stage: '1' };
    expect((await hubspotHandoff(missing).diagnose())[1]).toMatchObject({ status: 'fail' });
    const wrong = await hubspotHandoff({ token: 'pat-na1-not-a-key' }).diagnose();
    expect(wrong).toEqual([expect.objectContaining({ status: 'fail' })]);
  }, 20_000);

  it('creates the ticket, and takes the same report again as delivered', async () => {
    const send = hubspotHandoff({ token: token ?? '', owner, legalBasis });
    await send(report);
    await send(report);
  }, 30_000);

  it('finds one ticket by its handoff ID, with the subject and the contact', async () => {
    const response = await call(
      `/tickets/${report.id}?idProperty=askdare_handoff_id&properties=subject,content,hs_pipeline,hs_pipeline_stage&associations=contacts`,
    );
    expect(response.status).toBe(200);
    const ticket = (await response.json()) as {
      properties: Record<string, string | null>;
      associations?: { contacts?: { results: { id: string }[] } };
    };
    expect(ticket.properties['subject']).toBe('Handoff request from smoke: the bot could not help');
    expect(ticket.properties['hs_pipeline']).toBe('0');
    expect(ticket.properties['hs_pipeline_stage']).toBe('1');
    const contacts = new Set(ticket.associations?.contacts?.results.map(({ id }) => id));
    expect(contacts.size).toBe(1);
  }, 30_000);
});
