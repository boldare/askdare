'use client';
// Mirrors AI Elements' MessageResponse without Tailwind or shadcn/ui, on the same renderer.

import { Streamdown } from 'streamdown/core';

const SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** Keeps absolute http(s) and mailto links. Anything else loses its URL (ADR-0004, T4). */
const safeUrl = (url: string): string | null => {
  try {
    return SCHEMES.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
};

const NO_IMAGES = ['img'];

/**
 * An answer as untrusted Markdown. `streamdown/core` escapes raw HTML, links stay plain `<a>`
 * elements behind the URL check, and no image loads.
 */
export function MessageResponse({ children }: { readonly children: string }) {
  return (
    <Streamdown
      className="aie-response"
      linkSafety={{ enabled: false }}
      urlTransform={safeUrl}
      disallowedElements={NO_IMAGES}
      // No copy or download buttons on code and tables: they need Streamdown's Tailwind styles.
      controls={false}
    >
      {children}
    </Streamdown>
  );
}
