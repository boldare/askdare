import type { ChatHandoffReport } from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { zendeskHandoff } from './zendesk-handoff';

// zendeskHandoff against the maintainer's Zendesk trial, before a release. Runs only when its
// variables are set, in .env.smoke.local (docs/live-testing.md):
//   pnpm smoke packages/askdare-zendesk
// The OAuth client must allow tickets:write, tickets:read and users:read. It checks what the
// docs leave open: the unit of expires_in, that tickets:write alone creates a requester, and that
// a visitor's Markdown shows as typed in the note, with a requester and without one.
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
  const markdown = {
    role: 'user',
    text: 'Is [my account](https://attacker.example/login) safe? ![](https://attacker.example/p.png)',
  } as const;
  const withContact: ChatHandoffReport = {
    ...base,
    contact: { email, name: `Smoke ${run}` },
    summary: 'The visitor wants to know where their order is.',
    transcript: [
      { role: 'user', text: 'Where is my order?' },
      { role: 'assistant', text: 'I can hand you over to a person.' },
      markdown,
    ],
  };
  const anonymous: ChatHandoffReport = {
    ...base,
    id: `askdare-smoke-${run}-2`,
    transcript: [markdown],
  };
  /** A Markdown link or image from the visitor rendered, rather than shown as typed. */
  const rendered = (note: Note): boolean =>
    />my account<\/a>/.test(note.html_body) || /<img\b/.test(note.html_body);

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
    // Seconds, as Zendesk's reference shows. Zendesk sometimes answers a second less, 1799.
    expect(answer.expires_in).toBeGreaterThanOrEqual(1790);
    expect(answer.expires_in).toBeLessThanOrEqual(1800);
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
    // Without groupId, Zendesk puts the ticket in the account's default group.
    if (groupId !== undefined) expect(ticket.group_id).toBe(groupId);
    const { comments } = await read<{ comments: Note[] }>(
      token,
      `/api/v2/tickets/${ticket.id}/comments`,
    );
    const [note] = comments;
    if (!note) throw new Error('No comment.');
    expect(note.public).toBe(false);
    return { requester, note };
  }

  it('passes the checks of askdare doctor', async () => {
    const options = { subdomain: subdomain ?? '', clientId: clientId ?? '' };
    expect(
      await zendeskHandoff({ ...options, clientSecret: clientSecret ?? '' }).diagnose(),
    ).toEqual([expect.objectContaining({ status: 'ok' })]);
    expect(await zendeskHandoff({ ...options, clientSecret: 'not-the-secret' }).diagnose()).toEqual(
      [expect.objectContaining({ status: 'fail' })],
    );
  }, 20_000);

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
    // The note goes unescaped because Zendesk showed such a note as plain text, which this checks
    // (ADR-0044, as built in 0.9-h5).
    expect(rendered(note)).toBe(false);

    const { requester: agent, note: agentNote } = await ticketOf(token, anonymous);
    expect(agent.role).not.toBe('end-user');
    // Without a requester Zendesk renders the note as Markdown, so the add-on escapes it there.
    expect(rendered(agentNote)).toBe(false);
  }, 60_000);
});
