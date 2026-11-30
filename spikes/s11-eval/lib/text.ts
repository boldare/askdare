/** Normalisation for the deterministic fact checks: case, spaces, decimal commas, dashes. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[   ]/g, ' ')
    .replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2') // 12,99 → 12.99 (Polish decimals), not 5,000
    .replace(/[‐-―−]/g, '-')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ');
}

export function factsPresent(text: string, facts: readonly (readonly string[])[]): boolean {
  const haystack = normalize(text);
  return facts.every((alternatives) => alternatives.some((a) => haystack.includes(normalize(a))));
}

export function missingFacts(text: string, facts: readonly (readonly string[])[]): string[][] {
  const haystack = normalize(text);
  return facts.filter((alternatives) => !alternatives.some((a) => haystack.includes(normalize(a)))).map((a) => [...a]);
}
