import { errorDetails } from './error-details';

/** The contact property HubSpot requires on a new contact when the account's data privacy settings are on. */
export const LEGAL_BASIS_PROPERTY = 'hs_legal_basis';

/**
 * The values HubSpot accepts for `hs_legal_basis`, as its API listed them on 2026-12-15. The dash
 * in the first two is an en dash, in the third a hyphen, as HubSpot has them.
 */
export const LEGAL_BASES = [
  'Legitimate interest – prospect/lead',
  'Legitimate interest – existing customer',
  'Legitimate interest - other',
  'Performance of a contract',
  'Freely given consent from contact',
  'Not applicable',
] as const;

export type HubSpotLegalBasis = (typeof LEGAL_BASES)[number];

export type ContactRefusal = 'legal-basis' | 'other';

const MISSING_REQUIRED = /required properties were missing/i;

/**
 * What a refused contact upsert means. With data privacy settings on, which is the default for
 * accounts in the EU, HubSpot refuses to create a contact without a legal basis:
 * `400 VALIDATION_ERROR` "… required properties were missing: [hs_legal_basis]". An existing
 * contact is updated without one. The shape comes from a live run against such an account.
 */
export function contactRefusal(status: number, body: string): ContactRefusal {
  return status === 400 &&
    errorDetails(body).category === 'VALIDATION_ERROR' &&
    MISSING_REQUIRED.test(body) &&
    body.includes(LEGAL_BASIS_PROPERTY)
    ? 'legal-basis'
    : 'other';
}
