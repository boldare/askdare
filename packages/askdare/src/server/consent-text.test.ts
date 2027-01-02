import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { getChatConfig } from '../next/get-chat-config';
import { sha256Hex } from './consent-hash';
import { consentLocale, consentText, consentTextHash, consentVersion } from './consent-text';
import { publicConfig } from './public-config';

const base: BotDefinition = { id: 'support', model: 'test-model', instructions: 'Help.' };
const bot = (definition: Partial<BotDefinition> = {}) =>
  createBot({ ...base, consent: true, ...definition });

const nodeSha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('sha256Hex', () => {
  it('matches node:crypto on empty, long, multi-block and non-ASCII input', () => {
    for (const text of [
      '',
      'abc',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(64),
      'x'.repeat(1_000),
      'Zażółć gęślą jaźń 🙂',
    ]) {
      expect(sha256Hex(text), text.slice(0, 10)).toBe(nodeSha256(text));
    }
  });
});

describe('consentVersion (ADR-0050, decision 6)', () => {
  it('is askdare-1 for the built-in texts without a controller', () => {
    expect(consentVersion(bot())).toBe('askdare-1');
  });

  it('ends in 8 hex digits of the trimmed controller, so another controller is another version', () => {
    const acme = consentVersion(bot({ consent: { controller: ' Acme Ltd. ' } }));
    expect(acme).toBe(`askdare-1-${nodeSha256('Acme Ltd.').slice(0, 8)}`);
    expect(acme).toMatch(/^askdare-1-[0-9a-f]{8}$/);
    expect(consentVersion(bot({ consent: { controller: 'Other Ltd.' } }))).not.toBe(acme);
  });

  it("is the site's own version when it has one", () => {
    expect(consentVersion(bot({ consent: { controller: 'Acme', version: '2026-12' } }))).toBe(
      '2026-12',
    );
  });
});

describe('consentLocale', () => {
  it("keeps a fixed locale, canonicalizes auto's tag and falls back to English", () => {
    expect(consentLocale(bot({ widget: { locale: 'pl' } }), 'de')).toBe('pl');
    const auto = bot({ widget: { locale: 'auto' } });
    expect(consentLocale(auto, 'pl-pl')).toBe('pl-PL');
    expect(consentLocale(auto, undefined)).toBe('en');
    expect(consentLocale(bot(), 'de')).toBe('en');
  });
});

describe('consentText and consentTextHash (ADR-0050, decisions 3 and 4)', () => {
  it('fills the controller in, or the language’s words for the operator', () => {
    expect(consentText(bot({ consent: { controller: 'Acme Ltd.' } }), 'en')).toMatchObject({
      title: 'Before we start',
      accept: 'I agree',
      decline: 'No, thanks',
      controller: 'Acme Ltd.',
      privacyUrl: '',
    });
    expect(consentText(bot({ consent: { controller: 'Acme Ltd.' } }), 'en').text).toMatch(
      /^Acme Ltd\. uses an AI assistant/,
    );
    const polish = consentText(bot({ widget: { locale: 'auto' } }), 'pl');
    expect(polish.controller).toBe('Operator tej strony');
    expect(polish.text).toMatch(/^Operator tej strony korzysta/);
  });

  it('is 16 lowercase hex digits of a SHA-256 of the six strings', () => {
    const subject = bot({
      consent: { controller: 'Acme', privacyUrl: '/privacy' },
    });
    const shown = consentText(subject, 'en');
    const hash = consentTextHash(subject, 'en');
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(hash).toBe(
      nodeSha256(
        JSON.stringify([
          shown.title,
          shown.text,
          shown.accept,
          shown.decline,
          shown.controller,
          shown.privacyUrl,
        ]),
      ).slice(0, 16),
    );
  });

  it('changes with the words, the controller, the privacy link and the language', () => {
    const plain = consentTextHash(bot({ widget: { locale: 'auto' } }), 'en');
    const hashes = [
      plain,
      consentTextHash(
        bot({
          consent: { version: 'v2' },
          widget: { locale: 'auto', texts: { 'consent.title': 'First things first' } },
        }),
        'en',
      ),
      consentTextHash(bot({ consent: { controller: 'Acme' }, widget: { locale: 'auto' } }), 'en'),
      consentTextHash(
        bot({ consent: { privacyUrl: '/privacy' }, widget: { locale: 'auto' } }),
        'en',
      ),
      consentTextHash(bot({ widget: { locale: 'auto' } }), 'pl'),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
    // The same words give the same hash.
    expect(consentTextHash(bot({ widget: { locale: 'auto' } }), 'en')).toBe(plain);
  });
});

describe('the configuration of a bot with consent (ADR-0050, decision 3)', () => {
  it('carries the hash of the words it shows, and the privacy link without the AI notice', () => {
    const subject = bot({
      consent: { controller: 'Acme Ltd.', privacyUrl: '/privacy' },
      widget: { disclosure: false, locale: 'auto' },
    });
    for (const locale of ['en', 'de']) {
      const config = publicConfig(subject, '/api/chat', { locale });
      const texts = config.widget.texts;
      expect(texts['consent.text']).toBe(consentText(subject, locale).text);
      expect(texts['consent.text']).not.toContain('{controller}');
      expect(config.widget.disclosure).toBe(false);
      expect(config.consent).toEqual({
        when: 'first-message',
        text: consentTextHash(subject, locale),
        privacyUrl: '/privacy',
      });
      const shown = consentText(subject, locale);
      expect([
        texts['consent.title'],
        texts['consent.text'],
        texts['consent.accept'],
        texts['consent.decline'],
      ]).toEqual([shown.title, shown.text, shown.accept, shown.decline]);
    }
    const page = getChatConfig({ bots: [subject], bot: 'support', locale: 'de-DE' });
    expect(page.consent?.text).toBe(consentTextHash(subject, 'de-DE'));
    expect(page.widget.texts['consent.text']).toBe(consentText(subject, 'de-DE').text);
  });

  it('has no consent field without the setting, and leaves {controller} in the new texts', () => {
    const plain = createBot(base);
    const config = publicConfig(plain, '/api/chat');
    expect(config).not.toHaveProperty('consent');
    expect(config.widget.texts['consent.text']).toMatch(/^\{controller\} uses an AI assistant/);
    expect(getChatConfig({ bots: [plain], bot: 'support' })).not.toHaveProperty('consent');
  });

  it('leaves the privacy link out when there is none', () => {
    expect(publicConfig(bot(), '/api/chat').consent).toEqual({
      when: 'first-message',
      text: consentTextHash(bot(), 'en'),
    });
  });
});
