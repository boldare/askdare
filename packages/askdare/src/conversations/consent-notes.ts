import { CONSENT_VERSION } from '../bot/consent';
import type { ConsentGrant } from '../security/tokens';
import { newItemId } from './items';
import type { StoredItem } from './port';

/*
 * The fixed developer note that records a visitor's acceptance in the conversation (ADR-0050,
 * decision 4), as ADR-0022's notes record checked answers. Its first line carries the version,
 * the time in Unix seconds, the language and the text's hash, since some stores keep no times. The
 * sentence after it is fixed. It holds no name, address or content. Only developer messages count,
 * which only the server writes.
 */

const MARKER = '[askdare:consent]';
const SENTENCE =
  'The visitor agreed to the processing described in this version of the consent text.';
const LINE = /^\[askdare:consent\] (\S+) ([1-9][0-9]{0,15}) ([A-Za-z0-9-]{1,35}) ([0-9a-f]{16})$/;

/** The note of one acceptance, stored right before the message it came with. */
export function consentNote(grant: ConsentGrant): StoredItem {
  return {
    id: newItemId(),
    type: 'message',
    role: 'developer',
    parts: [
      {
        type: 'text',
        text: `${MARKER} ${grant.version} ${grant.at} ${grant.locale} ${grant.text}\n${SENTENCE}`,
      },
    ],
  };
}

/**
 * The acceptance a stored item records, when it is exactly a consent note: a developer message of
 * text only, the first line in the note's format, the fixed sentence, and nothing else.
 */
export function storedConsentNote(item: StoredItem): ConsentGrant | undefined {
  if (item.type !== 'message' || item.role !== 'developer') return undefined;
  if (item.parts.length === 0 || item.parts.some((part) => part.type !== 'text')) return undefined;
  const text = item.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
  const [first = '', second, ...rest] = text.split('\n');
  if (second !== SENTENCE || rest.length > 0) return undefined;
  const match = LINE.exec(first);
  const [, version = '', at = '', locale = '', hash = ''] = match ?? [];
  const seconds = Number(at);
  if (!match || !CONSENT_VERSION.test(version) || !Number.isSafeInteger(seconds)) return undefined;
  return { version, at: seconds, locale, text: hash };
}

/** Whether a stored item is a consent note. */
export const isConsentNote = (item: StoredItem): boolean => storedConsentNote(item) !== undefined;
