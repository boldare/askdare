import { describe, expect, it } from 'vitest';
import { errorDetails, type HubSpotErrorDetails } from './error-details';

const ID = 'a1b2c3d4-0000-4000-8000-123456789abc';
const body = (fields: Readonly<Record<string, unknown>>): string => JSON.stringify(fields);

const cases: readonly [string, string, HubSpotErrorDetails][] = [
  [
    'a category and a correlation ID',
    body({ category: 'MISSING_SCOPES', correlationId: ID }),
    { category: 'MISSING_SCOPES', correlationId: ID },
  ],
  ['a category of 64 characters', body({ category: 'A'.repeat(64) }), { category: 'A'.repeat(64) }],
  ['a category of 65 characters', body({ category: 'A'.repeat(65) }), {}],
  ['a category in lower case', body({ category: 'rate_limits' }), {}],
  ['a category with an address in it', body({ category: 'ada@example.com' }), {}],
  [
    'a correlation ID of 8 characters',
    body({ correlationId: 'abcdef01' }),
    { correlationId: 'abcdef01' },
  ],
  ['a correlation ID of 7 characters', body({ correlationId: 'abcdef0' }), {}],
  [
    'a correlation ID of 64 characters',
    body({ correlationId: 'a'.repeat(64) }),
    { correlationId: 'a'.repeat(64) },
  ],
  ['a correlation ID of 65 characters', body({ correlationId: 'a'.repeat(65) }), {}],
  ['a correlation ID that is not hexadecimal', body({ correlationId: 'not a uuid' }), {}],
  ['values that are not text', body({ category: 42, correlationId: true }), {}],
  ['a category in a list', body({ category: ['RATE_LIMITS'] }), {}],
  ['a correlation ID in a list', body({ correlationId: ['abcdef01'] }), {}],
  ['a body of null', 'null', {}],
  ['a body that is not JSON', '<html>Bad gateway</html>', {}],
  ['an empty body', '', {}],
];

describe('errorDetails', () => {
  it.each(cases)('reads %s', (_, text, expected) => {
    expect(errorDetails(text)).toEqual(expected);
  });
});
