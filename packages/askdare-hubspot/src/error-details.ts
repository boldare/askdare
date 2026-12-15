export interface HubSpotErrorDetails {
  readonly category?: string | undefined;
  readonly correlationId?: string | undefined;
}

const CATEGORY = /^[A-Z_]{1,64}$/;
const CORRELATION_ID = /^[0-9a-fA-F-]{8,64}$/;

/** The parts of HubSpot's error body that are safe to put into a message, when they look right. */
export function errorDetails(body: string): HubSpotErrorDetails {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const { category, correlationId } = parsed as Record<string, unknown>;
  return {
    category: typeof category === 'string' && CATEGORY.test(category) ? category : undefined,
    correlationId:
      typeof correlationId === 'string' && CORRELATION_ID.test(correlationId)
        ? correlationId
        : undefined,
  };
}
