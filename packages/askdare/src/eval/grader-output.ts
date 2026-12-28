import { z } from 'zod';
import type { GradeVerdict } from '../gateway';

/**
 * How long the grader call may take, retries included: it runs after the turns, within the eval
 * request's own time on the route.
 */
export const GRADER_DEADLINE_MS = 90_000;

/**
 * The Structured Outputs schema of one grader call: one `{ id, reasoning, pass }` per criterion,
 * keyed by its ID so each appears exactly once, reasoning before the verdict (keys come out in the
 * schema's order), every field required and `additionalProperties: false`, as strict mode needs.
 * Docs checked 2026-11-30:
 * https://developers.openai.com/api/docs/guides/structured-outputs#supported-schemas
 */
export function graderSchema(criteria: readonly string[]): Record<string, unknown> {
  const verdict = (id: string) => ({
    type: 'object',
    properties: {
      id: { type: 'string', enum: [id] },
      reasoning: { type: 'string' },
      pass: { type: 'boolean' },
    },
    required: ['id', 'reasoning', 'pass'],
    additionalProperties: false,
  });
  return {
    type: 'object',
    properties: Object.fromEntries(criteria.map((id) => [id, verdict(id)])),
    required: [...criteria],
    additionalProperties: false,
  };
}

const verdictSchema = z.object({ id: z.string(), reasoning: z.string(), pass: z.boolean() });

/** The verdicts in the criteria's order, or undefined when the output doesn't match the schema. */
export function readVerdicts(
  text: string,
  criteria: readonly string[],
): GradeVerdict[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null) return undefined;
  const verdicts: GradeVerdict[] = [];
  for (const id of criteria) {
    const parsed = verdictSchema.safeParse((json as Record<string, unknown>)[id]);
    if (!parsed.success || parsed.data.id !== id) return undefined;
    verdicts.push({ id, reasoning: parsed.data.reasoning, pass: parsed.data.pass });
  }
  return verdicts;
}
