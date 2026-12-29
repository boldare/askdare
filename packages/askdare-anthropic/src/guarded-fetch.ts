import { ForeignOriginError } from './errors';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';

/** The API version `@anthropic-ai/sdk` 1.25.0 sends. Set here, so no variable can change it. */
export const ANTHROPIC_VERSION = '2026-10-21';

/** Headers the SDK sets for itself that may go out, besides names starting with `x-stainless-`. */
const PASSED: ReadonlySet<string> = new Set(['accept', 'content-type', 'user-agent']);

/** What the SDK calls `fetch` with. */
type FetchInput = string | URL | Request;

/**
 * The `fetch` of the SDK's client (ADR-0047, decision 7, T51), a second line behind the client's
 * options: only the names of headers the SDK sets itself go through, `anthropic-beta` only as the
 * one beta of `refusalFallback`, and the version and the key are set last, whatever else the SDK
 * was given. A request to another origin never leaves, and a
 * redirect comes back as the error it is, never followed.
 */
export function guardedFetch(
  origin: string,
  key: string,
): (input: FetchInput, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.origin !== origin) throw new ForeignOriginError();
    const headers = new Headers();
    for (const [name, value] of new Headers(init?.headers)) {
      if (PASSED.has(name) || name.startsWith('x-stainless-')) headers.set(name, value);
      // One beta only, and never in a list: another could change what a request does or keeps.
      if (name === 'anthropic-beta' && value === SERVER_SIDE_FALLBACK_BETA) {
        headers.set(name, value);
      }
    }
    headers.set('anthropic-version', ANTHROPIC_VERSION);
    headers.set('authorization', `Bearer ${key}`);
    // Read when called, so a test can intercept it.
    return globalThis.fetch(url.href, { ...init, headers, redirect: 'manual' });
  };
}
