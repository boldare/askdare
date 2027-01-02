/*
 * The bounds of every check call (ADR-0052, decision 4). A visitor may be waiting for it, and it
 * is paid from the same budgets as the turn.
 */

/** What one check may write, thinking included. */
export const CHECK_MAX_OUTPUT_TOKENS = 1_000;

/** How long one check may take, retries included. */
export const CHECK_DEADLINE_MS = 5_000;

/** The most source text one check reads, cited sources first. */
export const CHECK_MAX_SOURCE_CHARS = 40_000;
