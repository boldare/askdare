import { describe, expect, it } from 'vitest';
import { type BotDefinition, createBot } from './define-bot';

const base: BotDefinition = { id: 'support', model: 'test-model', instructions: 'Help.' };
const bot = (definition: Partial<BotDefinition>) => createBot({ ...base, ...definition });

describe('consent in defineBot (ADR-0050, decision 1)', () => {
  it('resolves true to the defaults', () => {
    expect(bot({ consent: true }).consent).toEqual({
      controller: undefined,
      privacyUrl: undefined,
      version: undefined,
      when: 'first-message',
      askAgain: true,
      record: true,
    });
  });

  it('resolves false as if the setting were absent', () => {
    expect(bot({ consent: false }).consent).toBeUndefined();
    expect(bot({}).consent).toBeUndefined();
  });

  it('trims the controller, keeps the options, and takes the privacy link from the AI notice', () => {
    const resolved = bot({
      consent: { controller: '  Acme Ltd.  ', version: '2026-12', askAgain: false, record: false },
      widget: { disclosure: { privacyUrl: '/privacy' } },
    }).consent;
    expect(resolved).toEqual({
      controller: 'Acme Ltd.',
      privacyUrl: '/privacy',
      version: '2026-12',
      when: 'first-message',
      askAgain: false,
      record: false,
    });
    expect(
      bot({
        consent: { privacyUrl: 'https://example.com/consent' },
        widget: { disclosure: { privacyUrl: '/privacy' } },
      }).consent?.privacyUrl,
    ).toBe('https://example.com/consent');
    // The notice is off, so it gives no link.
    expect(
      bot({ consent: true, widget: { disclosure: false } }).consent?.privacyUrl,
    ).toBeUndefined();
  });

  const refused = (definition: Partial<BotDefinition>, reason: RegExp) =>
    expect(() => bot(definition)).toThrow(reason);

  it.each([
    ['consent.title', { 'consent.title': 'Hello' }],
    ['consent.text', { 'consent.text': 'We process your messages. Agree?' }],
    ['consent.accept', { 'consent.accept': 'Yes' }],
  ])('refuses %s replaced in the set for every language without a version', (key, texts) => {
    refused(
      { consent: true, widget: { texts } },
      new RegExp(`consent\\.version must be set, since widget\\.texts replaces ${key}`),
    );
    expect(bot({ consent: { version: 'v2' }, widget: { texts } }).consent?.version).toBe('v2');
  });

  it("refuses an own text in one language's set without a version", () => {
    const texts = { en: { 'header.title': 'Help' }, pl: { 'consent.text': 'Zgoda?' } };
    refused({ consent: true, widget: { texts } }, /consent\.version must be set.*consent\.text/);
    // Without the setting, the texts are only texts.
    expect(bot({ widget: { texts } }).consent).toBeUndefined();
    // Other consent texts need no version.
    const declined = bot({ consent: true, widget: { texts: { 'consent.decline': 'Nope' } } });
    expect(declined.consent?.version).toBeUndefined();
  });

  it('refuses versions the built-in texts use, and invalid ones', () => {
    refused({ consent: { version: 'askdare-2' } }, /consent\.version must not start with askdare-/);
    for (const version of ['', '-v1', 'v 1', 'v/1', 'x'.repeat(33), 'ü1']) {
      refused(
        { consent: { version } },
        /consent\.version must be 1 to 32 letters, digits, dots, underscores or dashes/,
      );
    }
    expect(bot({ consent: { version: 'A1._-b' } }).consent?.version).toBe('A1._-b');
    expect(bot({ consent: { version: 'x'.repeat(32) } }).consent?.version).toHaveLength(32);
  });

  it("refuses a when other than 'first-message'", () => {
    refused(
      { consent: { when: 'first-form' as 'first-message' } },
      /consent\.when must be 'first-message'/,
    );
  });

  it('refuses an empty, a blank or a 101-character controller, and control characters', () => {
    for (const controller of ['', '   ', 'x'.repeat(101), 'Acme\u0000Ltd', 'Acme\nLtd']) {
      refused({ consent: { controller } }, /consent\.controller must be 1 to 100 characters/);
    }
    expect(bot({ consent: { controller: 'x'.repeat(100) } }).consent?.controller).toHaveLength(100);
  });

  it('refuses a privacy link the notice would refuse, unknown keys and wrong types', () => {
    for (const privacyUrl of ['http://example.com/privacy', '//example.com', 'privacy', '']) {
      refused({ consent: { privacyUrl } }, /consent\.privacyUrl must be an https URL or a path/);
    }
    refused(
      { consent: { controller: 'Acme', extra: 1 } as unknown as BotDefinition['consent'] },
      /consent has an unknown key "extra"/,
    );
    refused(
      { consent: { askAgain: 'yes' } as unknown as BotDefinition['consent'] },
      /consent\.askAgain must be true or false/,
    );
    refused(
      { consent: 'yes' as unknown as BotDefinition['consent'] },
      /consent must be true, false or an object/,
    );
  });
});
