/**
 * The chat's sanitized Markdown renderer (src/react/markdown.tsx) and its link allowlist, in a
 * chunk of their own: the console loads it when an answer first shows, so the page itself stays
 * within its budget.
 */
export { Markdown, safeUrl } from '../react/markdown';
