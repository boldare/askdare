import { describe, expect, it } from 'vitest';
import { evalFileSchema } from '../eval/format';
import { draftCase, type ScrubKind, scrub } from './draft';

// A 👎 answer becomes a draft test case only through a person, with what the page can recognize
// as personal data replaced first (ADR-0035, decisions 2 and 5; 0.8-q4).

const counted = (text: string, identity?: Parameters<typeof scrub>[1]) => {
  const counts = new Map<ScrubKind, number>();
  return { text: scrub(text, identity, counts), counts: Object.fromEntries(counts) };
};

describe('scrub', () => {
  it('replaces email addresses, Unicode ones included', () => {
    expect(counted('Write to jan.kowalski+test@example.co.uk or zoë@exämple.de.')).toEqual({
      text: 'Write to [email] or [email].',
      counts: { email: 2 },
    });
  });

  it('replaces phone numbers as people write them', () => {
    expect(
      scrub('Call +48 600 123 456, +48 (22) 555 12 34, (555) 123-4567 or 0048-22-555-12-34.'),
    ).toBe('Call [phone], [phone], [phone] or [phone].');
  });

  it('keeps dates, prices and short numbers', () => {
    const text = 'Order of 2026-11-30 (30.11.2026), 3 items for 129.99, plan 12 345.';
    expect(scrub(text)).toBe(text);
  });

  it('replaces URLs with a query string, and keeps those without one', () => {
    expect(
      scrub('See https://shop.example.com/orders?id=42&token=abc and https://example.com/help.'),
    ).toBe('See [url] and https://example.com/help.');
    expect(scrub('www.example.com/reset?email=jan@example.com')).toBe('[url]');
    expect(scrub('Link: shop.example.com/reset?token=abc123 now')).toBe('Link: [url] now');
    expect(scrub('Back at https://app.test/cb#access_token=abc and app.test/help#faq.')).toBe(
      'Back at [url] and app.test/help#faq.',
    );
  });

  it('replaces long runs of digits: order, account and card numbers', () => {
    expect(counted('Order 12345678, card 4111111111111111, ZIP 00-950.')).toEqual({
      text: 'Order [number], card [number], ZIP 00-950.',
      counts: { number: 2 },
    });
    expect(scrub('IBAN PL61109010140000071219812874')).toBe('IBAN PL[number]');
  });

  it("replaces the signed-in visitor's identity fields, the name's parts included", () => {
    expect(
      counted(
        'I am Jan Kowalski (user u_8812), mail JAN@EXAMPLE.COM. Kowalski again; Jana stays.',
        {
          id: 'u_8812',
          name: 'Jan Kowalski',
          email: 'jan@example.com',
        },
      ),
    ).toEqual({
      text: 'I am [name] (user [user]), mail [email]. [name] again; Jana stays.',
      counts: { name: 2, user: 1, email: 1 },
    });
  });

  it('ignores identity fields too short to replace safely', () => {
    expect(scrub('Al is here', { name: 'Al' })).toBe('Al is here');
  });
});

describe('draftCase', () => {
  const now = Date.UTC(2026, 10, 30, 14, 32);

  it('builds a valid case file with one draft case and an empty expect', () => {
    const draft = draftCase({
      bot: 'support',
      language: 'pl',
      turns: [{ text: 'Hi, I am jan@example.com' }, { text: '  What is my order 1234567?  ' }],
      now,
    });
    expect(draft.file).toEqual({
      $schema: '../node_modules/@boldare/askdare/eval.schema.json',
      version: 1,
      bot: 'support',
      language: 'pl',
      cases: [
        {
          id: 'review/2026-11-30-1432',
          turns: ['Hi, I am [email]', 'What is my order [number]?'],
          expect: {},
          draft: true,
        },
      ],
    });
    expect(Object.fromEntries(draft.replaced)).toEqual({ email: 1, number: 1 });
    expect(evalFileSchema.safeParse(draft.file).success).toBe(true);
  });

  it('holds only the turns, never a comment or an answer', () => {
    const draft = draftCase({ bot: 'support', language: 'en', turns: [{ text: 'Price?' }], now });
    expect(Object.keys(draft.file.cases[0])).toEqual(['id', 'turns', 'expect', 'draft']);
  });

  it('leaves out turns that were only a file, counts files, and keeps the last 20 turns', () => {
    const turns = [
      { text: '', attachments: 1 },
      { text: 'See the photo', attachments: 2 },
      ...Array.from({ length: 21 }, (_, index) => ({ text: `Question ${index}` })),
    ];
    const draft = draftCase({ bot: 'support', language: 'en', turns, now });
    const [item] = draft.file.cases;
    expect(item.turns).toHaveLength(20);
    expect(item.turns[19]).toBe('Question 20');
    expect(draft.cut).toBe(2);
    expect(draft.attachments).toBe(2);
    expect(evalFileSchema.safeParse(draft.file).success).toBe(true);
  });
});
