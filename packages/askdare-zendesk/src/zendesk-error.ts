/**
 * Zendesk did not take the handoff. The message names the request, the status and at most
 * Zendesk's error code. It never quotes the report, the client secret or a token.
 */
export class ZendeskHandoffError extends Error {
  override readonly name: 'ZendeskHandoffError' = 'ZendeskHandoffError';
}
