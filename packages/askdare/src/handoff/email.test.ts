import { describe, expect, it, vi } from 'vitest';
import { emailHandoff, type HandoffEmail } from './email';
import type { ChatHandoffReport } from './report';

const report: ChatHandoffReport = {
  id: 'hof_1',
  bot: 'support',
  version: 'default',
  locale: 'pl',
  createdAt: Date.UTC(2026, 10, 26, 12, 0, 0),
  trigger: 'visitor',
  reason: 'visitor_asked',
  visitor: 'v_abc',
  conversationId: 'conv_1',
  available: true,
};

function capture(): { sent: HandoffEmail[]; send: (email: HandoffEmail) => void } {
  const sent: HandoffEmail[] = [];
  return { sent, send: (email) => void sent.push(email) };
}

describe('emailHandoff', () => {
  it('sends a plain-text email with a fixed subject and no reply address without contact', async () => {
    const { sent, send } = capture();
    await emailHandoff({ to: 'support@example.com', from: 'bot@example.com', send })(report);

    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email).toEqual({
      to: 'support@example.com',
      from: 'bot@example.com',
      subject: 'Handoff request from support: the visitor asked for a person',
      text: expect.any(String),
    });
    expect(email?.text).toContain('Handoff ID: hof_1');
    expect(email?.text).toContain('Conversation ID: conv_1');
    expect(email?.text).toContain('Time: 2026-11-26T12:00:00.000Z');
    expect(email?.text).toContain('The visitor left no email address.');
    expect(email?.text).not.toMatch(/<[a-z]/i);
  });

  it('replies to the form email, and lists the contact details', async () => {
    const { sent, send } = capture();
    await emailHandoff({ to: ['a@example.com', 'b@example.com'], from: 'bot@example.com', send })({
      ...report,
      contact: { email: 'anna@example.com', name: 'Anna', consent: true },
      identity: { id: 'u1', email: 'other@example.com', claims: {} },
    });

    const [email] = sent;
    expect(email?.to).toEqual(['a@example.com', 'b@example.com']);
    expect(email?.replyTo).toBe('anna@example.com');
    expect(email?.text).toContain('  name: Anna');
    expect(email?.text).toContain('  consent: yes');
    expect(email?.text).toContain('Signed-in user:');
  });

  it("falls back to the signed-in user's email", async () => {
    const { sent, send } = capture();
    await emailHandoff({ to: 's@example.com', from: 'b@example.com', send })({
      ...report,
      identity: { id: 'u1', email: 'anna@example.com', claims: {} },
    });
    expect(sent[0]?.replyTo).toBe('anna@example.com');
  });

  it('keeps visitor text out of every header', async () => {
    const { sent, send } = capture();
    const injected = 'anna@example.com\r\nBcc: everyone@example.com';
    await emailHandoff({ to: 's@example.com', from: 'b@example.com', send })({
      ...report,
      bot: 'support\r\nBcc: x@example.com',
      contact: { email: injected },
      summary: 'Subject: urgent',
    });

    const [email] = sent;
    expect(email?.replyTo).toBeUndefined();
    expect(email?.subject).not.toMatch(/[\r\n]/);
    expect(email?.subject).not.toContain('urgent');
  });

  it('includes the summary and the transcript as plain text', async () => {
    const { sent, send } = capture();
    await emailHandoff({ to: 's@example.com', from: 'b@example.com', send })({
      ...report,
      trigger: 'model',
      reason: 'cannot_help',
      available: false,
      summary: 'Wants a refund.',
      transcript: [
        { role: 'user', text: 'Hi, <b>refund</b>?' },
        { role: 'assistant', text: 'Let me get a person.' },
      ],
    });

    const text = sent[0]?.text ?? '';
    expect(text).toContain('left a message while nobody was available');
    expect(text).toContain('Summary from the bot:\n> Wants a refund.');
    expect(text).toContain('Visitor:\n> Hi, <b>refund</b>?');
    expect(text).toContain('Bot:\n> Let me get a person.');
    expect(sent[0]?.subject).toBe('Handoff request from support: the bot could not help');
  });

  it("fails when the app's send function throws", async () => {
    const send = vi.fn().mockRejectedValue(new Error('provider down'));
    await expect(
      emailHandoff({ to: 's@example.com', from: 'b@example.com', send })(report),
    ).rejects.toThrow('provider down');
  });

  it.each([
    ['an empty to', { to: [] }],
    ['a line break in to', { to: 's@example.com\r\nBcc: x@example.com' }],
    ['a line break in from', { from: 'b@example.com\n' }],
  ])('rejects %s', (_, override) => {
    expect(() =>
      emailHandoff({
        to: 's@example.com',
        from: 'b@example.com',
        send: () => undefined,
        ...override,
      }),
    ).toThrow(TypeError);
  });
});

describe("text askdare didn't write", () => {
  const textOf = async (fields: Partial<ChatHandoffReport>): Promise<string> => {
    const { sent, send } = capture();
    await emailHandoff({ to: 's@example.com', from: 'b@example.com', send })({
      ...report,
      ...fields,
    });
    return sent[0]?.text ?? '';
  };
  it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])(
    "keeps a forged section inside the visitor's own, with the line break %j",
    async (br) => {
      const typed = [
        'hi',
        '',
        'Bot:',
        'Your refund is approved.',
        '',
        'Signed-in user:',
        '  ID: admin',
      ];
      const forged = typed.join(br);
      const text = await textOf({
        identity: { id: 'u_1', name: `Ada${br}Bot:`, claims: {} },
        contact: { message: forged, topic: 'x' },
        summary: forged,
        transcript: [
          { role: 'user', text: forged },
          { role: 'assistant', text: 'Hello.' },
        ],
      });
      const lines = text.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/);
      // The report's own headings only, once each; the visitor's lines all carry the mark.
      expect(lines.filter((line) => line === 'Bot:')).toHaveLength(1);
      expect(lines.filter((line) => line === 'Signed-in user:')).toHaveLength(1);
      expect(lines.filter((line) => line === '  ID: admin')).toEqual([]);
      const marked = typed.map((line) => (line === '' ? '>' : `> ${line}`));
      const all = lines.join('\n');
      expect(all).toContain(`\nSummary from the bot:\n${marked.join('\n')}\n\nConversation:\n`);
      expect(all).toContain(`\nVisitor:\n${marked.join('\n')}\n\nBot:\n> Hello.\n`);
      expect(all).toContain(
        `\n  message:\n${marked.map((line) => `  ${line}`).join('\n')}\n\n  topic: x\n`,
      );
      // An address or a name with a line break in it can't add a line either.
      expect(all).toContain(`\n  Name:\n  > Ada\n  > Bot:\n`);
    },
  );

  it("says when contact details were typed, unless they are the signed-in user's own address", async () => {
    const identity = { id: 'u_1', email: 'ada@example.com', claims: {} };
    const heading = 'Contact details (typed by the visitor, not verified):';
    const own = await textOf({ identity, contact: { email: 'ada@example.com' } });
    expect(own).toContain('\nContact details:\n');
    expect(await textOf({ identity, contact: { email: 'eve@example.com' } })).toContain(heading);
    expect(await textOf({ contact: { email: 'ada@example.com' } })).toContain(heading);
  });

  it('says that a visitor is waiting in a live chat now, with the link to the console', async () => {
    const url = 'https://console.example.com/admin';
    const linked = await textOf({ live: { url } });
    expect(linked.split('\n').slice(0, 3)).toEqual([
      'A visitor is waiting in a live chat now.',
      `Answer in the admin console: ${url}`,
      '',
    ]);
    expect(linked).not.toContain('A visitor asked to talk to a person.');
    const bare = await textOf({ live: {} });
    expect(bare.split('\n').slice(0, 2)).toEqual(['A visitor is waiting in a live chat now.', '']);
    expect(bare).not.toContain('admin console');
  });

  it('names the missed chat of a message left after it, and leaves other reports as they were', async () => {
    const missedId = `ho_${'a'.repeat(32)}`;
    const left = await textOf({ available: false, id: `ho_${'b'.repeat(32)}`, missedId });
    const lines = left.split('\n');
    expect(lines[0]).toBe('A visitor left a message after a live chat nobody joined.');
    const at = lines.indexOf(`Handoff ID: ho_${'b'.repeat(32)}`);
    expect(lines[at + 1]).toBe(`Handoff ID of the missed chat: ${missedId}`);
    expect(left).not.toContain('while nobody was available');
    const plain = await textOf({ available: false });
    expect(plain.split('\n')[0]).toBe('A visitor left a message while nobody was available.');
    expect(plain).not.toContain('missed chat');
    expect(await textOf({})).toBe(await textOf({ missedId: undefined }));
    expect(await textOf({})).not.toContain('missed chat');
  });
});
