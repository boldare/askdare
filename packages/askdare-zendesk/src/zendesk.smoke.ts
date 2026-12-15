import type { ChatHandoffReport } from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { zendeskHandoff } from './zendesk-handoff';

// zendeskHandoff against the maintainer's Zendesk trial, before a release. Runs only when its
// variables are set, in .env.smoke.local (docs/live-testing.md):
//   pnpm smoke packages/askdare-zendesk
// The OAuth client must allow tickets:write, tickets:read and users:read. It settles what the
// docs leave open: the unit of expires_in, whether tickets:write alone creates a requester, and
// whether Zendesk renders the note as Markdown.
const env = process.env;
const subdomain = env['SMOKE_ZENDESK_SUBDOMAIN'];
const clientId = env['SMOKE_ZENDESK_CLIENT_ID'];
const clientSecret = env['SMOKE_ZENDESK_CLIENT_SECRET'];
const groupId = env['SMOKE_ZENDESK_GROUP_ID'] ? Number(env['SMOKE_ZENDESK_GROUP_ID']) : undefined;
const TIMEOUT_MS = 10_000;

interface Ticket {
  readonly id: number;
  readonly requester_id: number;
  readonly tags: readonly string[];
  readonly group_id: number | null;
}

interface Requester {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly role: string;
}

interface Note {
  readonly public: boolean;
  readonly html_body: string;
  readonly plain_body: string;
}

describe.skipIf(!subdomain || !clientId || !clientSecret)('zendeskHandoff on Zendesk', () => {
  if (!subdomain || !clientId || !clientSecret) return;
  const origin = `https://${subdomain.toLowerCase()}.zendesk.com`;
  const run = crypto.randomUUID().slice(0, 8);
  const email = `askdare-smoke-${run}@example.com`;
  const send = zendeskHandoff({ subdomain, clientId, clientSecret, groupId });
  const base: ChatHandoffReport = {
    id: `askdare-smoke-${run}-1`,
    bot: 'smoke',
    version: 'default',
    locale: 'en',
    createdAt: Date.now(),
    trigger: 'model',
    reason: 'cannot_help',
    visitor: `v_${run}`,
    conversationId: `conv_${run}`,
    available: true,
  };
  const withContact: ChatHandoffReport = {
    ...base,
    contact: { email, name: `Smoke ${run}` },
    summary: 'The visitor wants to know where their order is.',
    transcript: [
      { role: 'user', text: 'Where is my order?' },
      { role: 'assistant', text: 'I can hand you over to a person.' },
      {
        role: 'user',
        text: 'Is [my account](https://attacker.example/login) safe? ![](https://attacker.example/p.png)',
      },
    ],
  };
  const anonymous: ChatHandoffReport = { ...base, id: `askdare-smoke-${run}-2` };

  async function readToken(): Promise<string> {
    const response = await fetch(`${origin}/oauth/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: 'tickets:read users:read',
        expires_in: 1800,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    expect(response.status).toBe(200);
    const answer = (await response.json()) as { access_token: string; expires_in: number };
    // Settles the unit: seconds, as Zendesk's reference shows.
    expect(answer.expires_in).toBe(1800);
    return answer.access_token;
  }

  async function read<T>(token: string, path: string): Promise<T> {
    const response = await fetch(`${origin}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  }

  /**
   * The one ticket of a handoff, with its requester (sideloaded with `include=users`) and its
   * first comment, which must be private.
   */
  async function ticketOf(
    token: string,
    report: ChatHandoffReport,
  ): Promise<{ requester: Requester; note: Note }> {
    const { tickets, users } = await read<{ tickets: Ticket[]; users: Requester[] }>(
      token,
      `/api/v2/tickets?external_id=${encodeURIComponent(report.id)}&include=users`,
    );
    expect(tickets).toHaveLength(1);
    const [ticket] = tickets;
    if (!ticket) throw new Error('No ticket.');
    const requester = users.find((user) => user.id === ticket.requester_id);
    if (!requester) throw new Error('No requester.');
    expect(ticket.tags).toEqual(expect.arrayContaining(['askdare', report.reason]));
    expect(ticket.group_id ?? undefined).toBe(groupId);
    const { comments } = await read<{ comments: Note[] }>(
      token,
      `/api/v2/tickets/${ticket.id}/comments`,
    );
    const [note] = comments;
    if (!note) throw new Error('No comment.');
    expect(note.public).toBe(false);
    return { requester, note };
  }

  it('creates one ticket per handoff and reads them back', async () => {
    const startedAt = performance.now();
    await send(withContact);
    console.info(
      `zendeskHandoff, cold (token and ticket): ${Math.round(performance.now() - startedAt)} ms`,
    );
    await send(withContact);
    await send(anonymous);

    const token = await readToken();
    const { requester: visitor, note } = await ticketOf(token, withContact);
    // A new requester with tickets:write alone: the run settles it.
    expect(visitor.email).toBe(email);
    expect(visitor.name).toBe(`Smoke ${run}`);
    // The visitor's Markdown link and image show as typed, whether or not Zendesk renders the note.
    expect(note.html_body).not.toMatch(/>my account<\/a>/);
    expect(note.html_body).not.toMatch(/<img\b/);
    console.info(
      `zendeskHandoff, note rendered as Markdown: ${note.plain_body.includes('\\[') ? 'no' : 'yes'}`,
    );

    const { requester: agent } = await ticketOf(token, anonymous);
    expect(agent.role).not.toBe('end-user');
  }, 60_000);
});
