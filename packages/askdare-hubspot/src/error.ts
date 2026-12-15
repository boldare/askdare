/**
 * HubSpot did not take the handoff. Its message names the step and what went wrong, with
 * HubSpot's status, category and correlation ID when there are any. It never quotes the token,
 * the report or HubSpot's own message.
 */
export class HubSpotHandoffError extends Error {
  override readonly name: 'HubSpotHandoffError' = 'HubSpotHandoffError';
}
