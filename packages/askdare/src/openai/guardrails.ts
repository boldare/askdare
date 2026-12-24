import type OpenAI from 'openai';
import type { ModerationRequest, ModerationResult } from '../gateway';

/**
 * Classifies texts with the moderation endpoint, `POST /v1/moderations`
 * (https://developers.openai.com/api/docs/guides/moderation). The endpoint, rather than the
 * `moderation` parameter of `responses.create`, because a visitor's message must be checked before
 * the model sees it and the conversation stores it, and an answer across all of a turn's steps.
 */
export async function moderate(
  client: OpenAI,
  { model, input, signal }: ModerationRequest,
): Promise<ModerationResult> {
  const response = await client.moderations.create(
    { model, input: [...input] },
    signal ? { signal } : undefined,
  );
  const categories = new Set<string>();
  let flagged = false;
  for (const result of response.results) {
    flagged ||= result.flagged;
    // New categories appear over time, so the keys are read as they come.
    for (const [category, hit] of Object.entries(result.categories)) {
      if (hit === true) categories.add(category);
    }
  }
  return { flagged, categories: [...categories] };
}
