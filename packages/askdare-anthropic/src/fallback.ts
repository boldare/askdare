import type { Block } from './native-data';

/**
 * The beta of Anthropic's retry after a refusal (ADR-0047, decision 4): the only `anthropic-beta`
 * value the adapter sends, on every request of a model with `refusalFallback`.
 */
export const SERVER_SIDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Where one model's output gives way to the next model's. */
export const isFallback = (block: Block): boolean => block.type === 'fallback';
