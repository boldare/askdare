import type { ChatHandoffReport } from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES, ticketJson } from './ticket';

const report: ChatHandoffReport = {
  id: 'hof_1',
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: Date.UTC(2026, 11, 14, 9, 30),
  trigger: 'model',
  reason: 'complaint',
  visitor: 'v_abc',
  conversationId: 'conv_1',
  available: true,
};

interface Ticket {
  readonly subject: string;
  readonly comment: { readonly body: string; readonly public: boolean };
  readonly requester?: { readonly name: string; readonly email: string };
  readonly external_id: string;
  readonly tags: readonly string[];
  readonly group_id?: number;
}

const ticket = (
  overrides: Partial<ChatHandoffReport> = {},
  settings: { tags?: readonly string[]; groupId?: number } = {},
): Ticket =>
  (
    JSON.parse(ticketJson({ ...report, ...overrides }, { tags: ['askdare'], ...settings })) as {
      ticket: Ticket;
    }
  ).ticket;

const identity = { id: 'u_7', name: 'Ben Doe', email: 'ben@example.com', claims: {} };

describe('the requester', () => {
  it('comes from the contact', () => {
    const { requester } = ticket({
      contact: { email: 'anna@example.com', name: '  Anna\nSmith ' },
      identity,
    });
    expect(requester).toEqual({ name: 'Anna Smith', email: 'anna@example.com' });
  });

  it('comes from the identity without a contact', () => {
    expect(ticket({ identity }).requester).toEqual({ name: 'Ben Doe', email: 'ben@example.com' });
  });

  it('takes the identity name, then the email local part, when the contact has no name', () => {
    expect(ticket({ contact: { email: 'anna@example.com' }, identity }).requester?.name).toBe(
      'Ben Doe',
    );
    expect(
      ticket({ contact: { email: 'anna@example.com', name: true }, identity }).requester?.name,
    ).toBe('Ben Doe');
    expect(ticket({ contact: { email: 'anna@example.com', name: ' ' } }).requester?.name).toBe(
      'anna',
    );
  });

  it('puts the name on one line', () => {
    const name = `Anna${String.fromCharCode(0x2028)}Smith\r\n`;
    expect(ticket({ contact: { email: 'anna@example.com', name } }).requester?.name).toBe(
      'Anna Smith',
    );
  });

  it('cuts the name at 255 characters', () => {
    const { requester } = ticket({ contact: { email: 'a@example.com', name: '😀'.repeat(300) } });
    expect(Array.from(requester?.name ?? '')).toHaveLength(255);
  });

  it('is left out for an invalid email', () => {
    const invalid = ticket({ contact: { email: 'Anna <anna@example.com>', name: 'Anna' } });
    expect(invalid).not.toHaveProperty('requester');
    expect(invalid.comment.body).toMatch(
      /The visitor's email address isn't one Zendesk can take as a requester, so the requester is the OAuth client's agent\.\n$/,
    );
    for (const email of [true, '  ']) {
      const none = ticket({ contact: { email } });
      expect(none).not.toHaveProperty('requester');
      expect(none.comment.body).toContain('The visitor left no email address');
    }
  });

  it("doesn't fall back to the identity's email after an invalid contact email, as emailHandoff", () => {
    expect(ticket({ contact: { email: 'not an address' }, identity })).not.toHaveProperty(
      'requester',
    );
  });

  it('is left out without a contact', () => {
    const anonymous = ticket();
    expect(anonymous).not.toHaveProperty('requester');
    expect(anonymous.comment.body).toMatch(
      /The visitor left no email address, so the requester is the OAuth client's agent\.\n$/,
    );
  });
});

describe('the fields', () => {
  it('has a fixed subject, a private note and the handoff ID as external_id', () => {
    const fields = ticket({ bot: 'sup\nport' });
    expect(fields.subject).toBe('Handoff request from sup port: a complaint');
    expect(fields.comment.public).toBe(false);
    expect(fields.external_id).toBe('hof_1');
  });

  it('tags askdare and the reason by default', () => {
    expect(ticket().tags).toEqual(['askdare', 'complaint']);
  });

  it('puts custom tags before the reason, without duplicates', () => {
    expect(ticket({ reason: 'sales' }, { tags: ['chat', 'sales'] }).tags).toEqual([
      'chat',
      'sales',
    ]);
    expect(ticket({}, { tags: [] }).tags).toEqual(['complaint']);
  });

  it('sends group_id only when set', () => {
    expect(ticket({}, { groupId: 123 }).group_id).toBe(123);
    expect(ticket()).not.toHaveProperty('group_id');
  });
});

describe('the note', () => {
  it('holds the report fields and the reply line', () => {
    const { body } = ticket({
      identity,
      contact: { email: 'anna@example.com', name: 'Anna', consent: true, newsletter: false },
    }).comment;
    expect(body).toBe(
      [
        'A visitor asked to talk to a person.',
        '',
        'Bot: support',
        'Reason: a complaint',
        'Requested by: the bot',
        'Language: en',
        'Time: 2026-12-14T09:30:00.000Z',
        'Handoff ID: hof_1',
        'Conversation ID: conv_1',
        'Visitor: v_abc',
        '',
        'Signed-in user:',
        '  ID: u_7',
        '  Name: Ben Doe',
        '  Email: ben@example.com',
        '',
        'Contact details:',
        '  email: anna@example.com',
        '  name: Anna',
        '  consent: yes',
        '  newsletter: no',
        '',
        'Reply publicly on this ticket to answer the visitor at anna@example.com.',
        '',
      ].join('\n'),
    );
  });

  it('says when the visitor left a message while nobody was available', () => {
    expect(ticket({ available: false, trigger: 'visitor' }).comment.body).toMatch(
      /^A visitor left a message while nobody was available\.\n[\s\S]*Requested by: the visitor \(button\)/,
    );
  });

  it('lists only the ID of a signed-in user without a name or an email', () => {
    const { body } = ticket({ identity: { id: 'u7', claims: {} } }).comment;
    expect(body).toContain('\nSigned-in user:\n  ID: u7\n\nThe visitor left no email address');
  });

  it('has no summary or messages for a `none` report', () => {
    const { body } = ticket().comment;
    expect(body).not.toContain('Summary from the bot:');
    expect(body).not.toContain('Conversation:');
  });

  it('has no conversation heading for an empty transcript', () => {
    expect(ticket({ transcript: [] }).comment.body).not.toContain('Conversation:');
  });

  it('adds the summary', () => {
    const { body } = ticket({ summary: 'Wants a refund.' }).comment;
    expect(body).toContain('\nSummary from the bot:\nWants a refund.\n');
    expect(body).not.toContain('Conversation:');
  });

  it('adds the transcript', () => {
    const { body } = ticket({
      summary: 'Wants a refund.',
      transcript: [
        { role: 'user', text: 'My order is late.' },
        { role: 'assistant', text: 'Sorry about that.' },
      ],
    }).comment;
    expect(body).toContain(
      '\nConversation:\n\nVisitor:\nMy order is late.\n\nBot:\nSorry about that.\n',
    );
  });

  it('leaves out the oldest messages to stay within 60,000 bytes', () => {
    const transcript = Array.from({ length: 50 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `message ${index} ${'ż'.repeat(1500)}`,
    }));
    const { body } = ticket({ transcript }).comment;
    const bytes = new TextEncoder().encode(body).length;

    // Zendesk cuts at 64 kB without an error. Each message here is about 3,020 bytes, so a body
    // that kept one message too few would be under 56,900.
    expect(MAX_BODY_BYTES).toBe(60_000);
    expect(bytes).toBeLessThanOrEqual(60_000);
    expect(bytes).toBeGreaterThan(56_900);
    const kept = (body.match(/^message \d+ /gm) ?? []).length;
    const dropped = 50 - kept;
    expect(dropped).toBeGreaterThan(0);
    expect(body).toContain(`(${dropped} earlier messages left out to fit Zendesk's size limit.)`);
    expect(body).not.toContain(`message ${dropped - 1} `);
    expect(body).toContain(`message ${dropped} `);
    expect(body).toContain('message 49 ');
    expect(body).toMatch(/The visitor left no email address, .*\n$/);
  });

  it('says one earlier message when one was left out', () => {
    const transcript = [
      { role: 'user' as const, text: `first ${'a'.repeat(35_000)}` },
      { role: 'assistant' as const, text: `second ${'b'.repeat(35_000)}` },
    ];
    const { body } = ticket({ transcript }).comment;
    expect(body).toContain("(1 earlier message left out to fit Zendesk's size limit.)");
    expect(body).not.toContain('first ');
    expect(body).toContain('second ');
  });

  it('cuts the text on a character boundary as a last resort', () => {
    const { body } = ticket({ summary: '😀'.repeat(20_000) }).comment;
    const bytes = new TextEncoder().encode(body).length;

    // An emoji is 4 bytes, so a cut on a character boundary loses at most 3.
    expect(bytes).toBeLessThanOrEqual(60_000);
    expect(bytes).toBeGreaterThan(59_996);
    expect(body).not.toContain(String.fromCharCode(0xfffd));
    expect(body).toMatch(/😀\n\(Cut to fit Zendesk's size limit\.\)\n$/);
  });
});

describe('the text in the note', () => {
  const link = '[click](https://evil.example)';
  const escapedLink = '\\[click\\](https://evil.example)';

  it('is escaped without a requester, since Zendesk then renders it as Markdown', () => {
    const { body } = ticket({
      identity: { id: 'u_[7]', name: `Ben ${link}`, email: 'b_n@example.com', claims: {} },
      contact: { email: 'a,b@example.com', message: `**See** ${link}\n# Urgent\n<b>now</b>` },
      summary: 'The visitor shared ![](https://evil.example/p.png)',
      transcript: [{ role: 'user', text: link }],
    }).comment;

    expect(body).toContain('  ID: u\\_\\[7\\]\n');
    expect(body).toContain('  Email: b\\_n@example.com\n');
    expect(body).toContain(`  Name: Ben ${escapedLink}\n`);
    expect(body).toContain(
      `  message: \\*\\*See\\*\\* ${escapedLink}\n\\# Urgent\n\\<b\\>now\\</b\\>\n`,
    );
    expect(body).toContain(
      '\nSummary from the bot:\nThe visitor shared !\\[\\](https://evil.example/p.png)\n',
    );
    expect(body).toContain(`\nVisitor:\n${escapedLink}\n`);
    expect(body).toContain('\nHandoff ID: hof_1\nConversation ID: conv_1\nVisitor: v_abc\n');
    expect(body).not.toMatch(/(^|[^\\])[[\]<>]/m);
  });

  it.each([`${link}@example.com`, 'a,b@example.com'])(
    'is escaped for %s, an address the form takes and the transport refuses',
    (email) => {
      const fields = ticket({ contact: { email, message: link } });
      expect(fields).not.toHaveProperty('requester');
      expect(fields.comment.body).toContain(`  email: ${email.replace(link, escapedLink)}\n`);
      expect(fields.comment.body).toContain(`  message: ${escapedLink}\n`);
      expect(fields.comment.body).toMatch(/isn't one Zendesk can take as a requester/);
    },
  );

  it('goes as typed with a requester, since Zendesk then shows it as plain text', () => {
    const { body } = ticket({
      identity: { id: 'u_[7]', name: `Ben ${link}`, email: 'b_n@example.com', claims: {} },
      contact: { email: 'a_b@example.com', message: `**See** ${link}\n# Urgent\n<b>now</b>` },
      summary: 'The visitor shared ![](https://evil.example/p.png)',
      transcript: [{ role: 'user', text: link }],
    }).comment;

    expect(body).toContain('  ID: u_[7]\n');
    expect(body).toContain(`  Name: Ben ${link}\n`);
    expect(body).toContain('  Email: b_n@example.com\n');
    expect(body).toContain(`  message: **See** ${link}\n# Urgent\n<b>now</b>\n`);
    expect(body).toContain(
      '\nSummary from the bot:\nThe visitor shared ![](https://evil.example/p.png)\n',
    );
    expect(body).toContain(`\nVisitor:\n${link}\n`);
    expect(body).toContain('to answer the visitor at a_b@example.com.\n');
    expect(body).not.toContain('\\');
  });
});
