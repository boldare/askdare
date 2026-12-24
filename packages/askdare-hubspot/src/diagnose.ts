import type { HandoffCheck } from '@boldare/askdare/next';
import { HubSpotHandoffError } from './error';
import { HUBSPOT_API_VERSION, hubspotRequest, statusError } from './request';
import { HANDOFF_ID_PROPERTY } from './ticket-refusal';

const CREATE_FIX = `Create the ticket property ${HANDOFF_ID_PROPERTY} as single-line text with unique values, as the README says.`;

/**
 * What `askdare doctor` asks HubSpot: whether it takes the key, and whether the property that keeps
 * a handoff from making two tickets exists and holds unique values. It reads one property and
 * writes nothing.
 */
export async function diagnoseHubSpot(token: string): Promise<readonly HandoffCheck[]> {
  try {
    const answer = await hubspotRequest({
      token,
      step: 'property',
      path: `/crm/properties/${HUBSPOT_API_VERSION}/tickets/${HANDOFF_ID_PROPERTY}`,
      startedAt: Date.now(),
      readResult: true,
    });
    if (answer.ok) {
      const { hasUniqueValue } = (answer.result ?? {}) as { hasUniqueValue?: unknown };
      return hasUniqueValue === true
        ? [
            {
              status: 'ok',
              title: `HubSpot takes the key, and ${HANDOFF_ID_PROPERTY} holds unique values.`,
            },
          ]
        : [
            {
              status: 'fail',
              title: `The ticket property ${HANDOFF_ID_PROPERTY} doesn't require unique values in HubSpot, so one handoff can make two tickets.`,
              fix: "HubSpot sets unique values only when a property is created. See 'Set up HubSpot' in the add-on's README.",
            },
          ];
    }
    const { message } = statusError('property', answer.status, answer.body);
    if (answer.status === 404) {
      return [
        {
          status: 'fail',
          title: `The ticket property ${HANDOFF_ID_PROPERTY} does not exist in HubSpot.`,
          fix: CREATE_FIX,
        },
      ];
    }
    // The scopes that read a property aren't the ones a ticket needs, so a 403 proves nothing.
    if (answer.status === 401) {
      return [
        {
          status: 'fail',
          title: message,
          fix: 'Check the service key you pass as token.',
        },
      ];
    }
    return [{ status: 'warn', title: `HubSpot could not be checked. ${message}` }];
  } catch (error) {
    if (!(error instanceof HubSpotHandoffError)) throw error;
    return [{ status: 'warn', title: `HubSpot could not be checked. ${error.message}` }];
  }
}
