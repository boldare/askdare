import { UNTRUSTED } from '../tools/outputs';

/**
 * Untrusted text as a model that judges it reads it (ADR-0019): JSON-encoded inside the wrapper,
 * so nothing in it can close the wrapper early. The grader's and the checks' input.
 */
export function untrustedInput(value: unknown): string {
  return JSON.stringify({ [UNTRUSTED]: value });
}
