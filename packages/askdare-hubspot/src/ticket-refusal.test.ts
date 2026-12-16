import { describe, expect, it } from 'vitest';
import { type TicketRefusal, ticketRefusal } from './ticket-refusal';

const answer = (category: string, message: string): string =>
  JSON.stringify({
    status: 'error',
    message,
    correlationId: 'a1b2c3d4-0000-4000-8000-123456789abc',
    category,
  });

const invalid = (name: string, message: string, error?: string): string =>
  answer(
    'VALIDATION_ERROR',
    `Property values were not valid: ${JSON.stringify([{ isValid: false, message, error, name }])}`,
  );

const REPEATED = invalid('askdare_handoff_id', '1234 already has that value.');
const MISSING = invalid(
  'askdare_handoff_id',
  'Property "askdare_handoff_id" does not exist',
  'PROPERTY_DOESNT_EXIST',
);

const cases: readonly [string, number, string, TicketRefusal][] = [
  ['a 400 for a repeated handoff ID', 400, REPEATED, 'duplicate'],
  [
    'a 400 for a repeated handoff ID, in other case',
    400,
    invalid('askdare_handoff_id', '1234 Already Has That Value.'),
    'duplicate',
  ],
  [
    'a 409 naming the property',
    409,
    answer('CONFLICT', 'askdare_handoff_id is taken.'),
    'duplicate',
  ],
  ['a 409 OBJECT_ALREADY_EXISTS', 409, answer('OBJECT_ALREADY_EXISTS', 'Exists.'), 'duplicate'],
  ['a 400 for the missing property', 400, MISSING, 'missing-property'],
  ['a 409 for the missing property', 409, MISSING, 'other'],
  [
    'a 400 for another missing property',
    400,
    invalid('some_other_property', 'Property does not exist', 'PROPERTY_DOESNT_EXIST'),
    'other',
  ],
  ['another 409', 409, answer('CONFLICT', 'Conflict.'), 'other'],
  ['a 400 OBJECT_ALREADY_EXISTS', 400, answer('OBJECT_ALREADY_EXISTS', 'Exists.'), 'other'],
  [
    'a 400 naming the property for another reason',
    400,
    invalid('askdare_handoff_id', 'The value is too long.'),
    'other',
  ],
  [
    'a 400 for a repeated value of another property',
    400,
    invalid('some_other_property', '1234 already has that value.'),
    'other',
  ],
  ['a 500 that reads like a repeated handoff ID', 500, REPEATED, 'other'],
  ['a 409 without a body', 409, '', 'other'],
];

describe('ticketRefusal', () => {
  it.each(cases)('reads %s', (_, status, body, expected) => {
    expect(ticketRefusal(status, body)).toBe(expected);
  });
});
