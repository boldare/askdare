import type { StoredCitation, StoredPart } from '../conversations/port';
import { citationKey } from '../knowledge/passages';

/**
 * Adds an answer's consulted sources to its last text part, after the citations it has: the order
 * the live answer numbered them in. A source the part already cites isn't added twice.
 */
export function withConsulted(
  parts: readonly StoredPart[],
  consulted: readonly StoredCitation[] | undefined,
): StoredPart[] {
  const last = parts.findLastIndex((part) => part.type === 'text');
  const part = parts[last];
  if (!consulted?.length || part?.type !== 'text') return [...parts];
  const keys = new Set((part.citations ?? []).map(citationKey));
  const added = consulted.filter((citation) => !keys.has(citationKey(citation)));
  if (added.length === 0) return [...parts];
  return parts.map((candidate, index) =>
    index === last ? { ...part, citations: [...(part.citations ?? []), ...added] } : candidate,
  );
}
