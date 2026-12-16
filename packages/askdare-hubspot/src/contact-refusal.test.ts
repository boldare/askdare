import { describe, expect, it } from 'vitest';
import { type ContactRefusal, contactRefusal } from './contact-refusal';

const answer = (category: string, message: string): string =>
  JSON.stringify({
    status: 'error',
    message,
    correlationId: 'a1b2c3d4-0000-4000-8000-123456789abc',
    category,
  });

// As HubSpot answered on 2026-12-15, for an account with data privacy settings on.
const LEGAL_BASIS_MISSING = answer(
  'VALIDATION_ERROR',
  'Cannot create object with type: CONTACT. The following required properties were missing: [hs_legal_basis]',
);

const cases: readonly [string, number, string, ContactRefusal][] = [
  ['the missing legal basis', 400, LEGAL_BASIS_MISSING, 'legal-basis'],
  [
    'the missing legal basis, in other case',
    400,
    answer('VALIDATION_ERROR', 'The Following Required Properties Were Missing: [hs_legal_basis]'),
    'legal-basis',
  ],
  [
    'another missing property',
    400,
    answer(
      'VALIDATION_ERROR',
      'Cannot create object with type: CONTACT. The following required properties were missing: [firstname]',
    ),
    'other',
  ],
  [
    'an invalid legal basis',
    400,
    answer(
      'VALIDATION_ERROR',
      'Property values were not valid: [{"isValid":false,"message":"bogus was not one of the allowed options","error":"INVALID_OPTION","name":"hs_legal_basis"}]',
    ),
    'other',
  ],
  ['the same message with another status', 409, LEGAL_BASIS_MISSING, 'other'],
  [
    'the same message with another category',
    400,
    answer('INVALID_EMAIL', 'The following required properties were missing: [hs_legal_basis]'),
    'other',
  ],
  ['a body that is not JSON', 400, 'required properties were missing: [hs_legal_basis]', 'other'],
  ['an empty body', 400, '', 'other'],
];

describe('contactRefusal', () => {
  it.each(cases)('takes %s as %s', (_, status, body, expected) => {
    expect(contactRefusal(status, body)).toBe(expected);
  });
});
