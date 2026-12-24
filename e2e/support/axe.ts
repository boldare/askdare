// The criteria axe can check, up to WCAG 2.2 AA (docs/accessibility.md). Selecting rules by tag also
// runs those axe leaves off by default, such as target-size (2.5.8).
export const AXE_TAGS: readonly string[] = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
  'best-practice',
];
