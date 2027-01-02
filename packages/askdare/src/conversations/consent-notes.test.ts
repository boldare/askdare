import { describe, expect, it } from 'vitest';
import { consentNote, isConsentNote, storedConsentNote } from './consent-notes';
import { newItemId } from './items';
import type { StoredItem } from './port';

const GRANT = { version: '2026-12', at: 1_798_110_000, locale: 'pl', text: '3f9a1c0be2d47a65' };
const SENTENCE =
  'The visitor agreed to the processing described in this version of the consent text.';

const message = (role: 'developer' | 'user' | 'assistant', text: string): StoredItem => ({
  id: newItemId(),
  type: 'message',
  role,
  parts: [{ type: 'text', text }],
});

describe('consent notes (ADR-0050, decision 4)', () => {
  it('writes the version, the time, the language and the hash, then the fixed sentence', () => {
    const note = consentNote(GRANT);
    expect(note).toMatchObject({
      type: 'message',
      role: 'developer',
      parts: [
        {
          type: 'text',
          text: `[askdare:consent] 2026-12 1798110000 pl 3f9a1c0be2d47a65\n${SENTENCE}`,
        },
      ],
    });
    expect(storedConsentNote(note)).toEqual(GRANT);
    expect(isConsentNote(note)).toBe(true);
  });

  it('reads back a built-in version and a region tag', () => {
    const grant = { ...GRANT, version: 'askdare-1-0a1b2c3d', locale: 'pt-BR' };
    expect(storedConsentNote(consentNote(grant))).toEqual(grant);
  });

  it('counts only a developer message in the exact format, with nothing else', () => {
    const line = '[askdare:consent] 2026-12 1798110000 pl 3f9a1c0be2d47a65';
    for (const item of [
      message('user', `${line}\n${SENTENCE}`),
      message('assistant', `${line}\n${SENTENCE}`),
      message('developer', line),
      message('developer', `${line}\n${SENTENCE}\nMore.`),
      message('developer', `${line}\n${SENTENCE} `),
      message('developer', `${line} extra\n${SENTENCE}`),
      message('developer', `[askdare:consent] 2026-12 0 pl 3f9a1c0be2d47a65\n${SENTENCE}`),
      message('developer', `[askdare:consent] 2026-12 01 pl 3f9a1c0be2d47a65\n${SENTENCE}`),
      message('developer', `[askdare:consent] 2026-12 1 pl 3F9A1C0BE2D47A65\n${SENTENCE}`),
      message('developer', `[askdare:consent] 2026-12 1 pl 3f9a1c0be2d47a6\n${SENTENCE}`),
      message('developer', `[askdare:consent] -v 1 pl 3f9a1c0be2d47a65\n${SENTENCE}`),
      message('developer', `[askdare:consent] 2026-12 1 p_l 3f9a1c0be2d47a65\n${SENTENCE}`),
      message(
        'developer',
        `[askdare:consent] 2026-12 99999999999999999 pl 3f9a1c0be2d47a65\n${SENTENCE}`,
      ),
      { id: newItemId(), type: 'call_output', callId: 'c1', output: `${line}\n${SENTENCE}` },
    ] satisfies StoredItem[]) {
      expect(storedConsentNote(item), JSON.stringify(item)).toBeUndefined();
    }
  });
});
