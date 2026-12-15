/**
 * HubSpot did not take the handoff. Its message names the step, the status, HubSpot's category
 * and correlation ID, and never quotes the token, the report or HubSpot's own message.
 */
export class HubSpotHandoffError extends Error {
  override readonly name: 'HubSpotHandoffError' = 'HubSpotHandoffError';
}
