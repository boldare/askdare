import { errorDetails } from './error-details';

/** The ticket property, created with unique values, that holds each report's `id`. */
export const HANDOFF_ID_PROPERTY = 'askdare_handoff_id';

export type TicketRefusal = 'duplicate' | 'missing-property' | 'other';

const ALREADY_HAS_VALUE = /already has that value/i;

/**
 * What a refused ticket means. A duplicate of `askdare_handoff_id` is the same handoff sent
 * again, so it counts as delivered. The shapes come from HubSpot's docs and community reports,
 * and the live smoke test checks them.
 */
export function ticketRefusal(status: number, body: string): TicketRefusal {
  const namesProperty = body.includes(HANDOFF_ID_PROPERTY);
  if (body.includes('PROPERTY_DOESNT_EXIST')) {
    return status === 400 && namesProperty ? 'missing-property' : 'other';
  }
  if (
    status === 409 &&
    (namesProperty || errorDetails(body).category === 'OBJECT_ALREADY_EXISTS')
  ) {
    return 'duplicate';
  }
  if (status === 400 && namesProperty && ALREADY_HAS_VALUE.test(body)) return 'duplicate';
  return 'other';
}
