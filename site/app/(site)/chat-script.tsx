'use client';

import { useEffect } from 'react';

interface Askdare {
  (...call: unknown[]): void;
  q?: unknown[][];
}

declare global {
  interface Window {
    askdare?: Askdare;
  }
}

/**
 * Adds the chat's script once React has hydrated the page. The loader adds its own elements
 * (inside `target` in inline mode), and React must never find them while it hydrates. `theme` and
 * `greeting` are what the chat starts with; later ones go through askdare('configure') too.
 */
export function ChatScript({
  bot,
  target,
  theme,
  greeting,
}: {
  readonly bot: string;
  readonly target?: string;
  readonly theme?: string;
  readonly greeting?: string;
}) {
  useEffect(() => {
    // Development runs effects twice; one script is enough.
    if (document.querySelector('script[data-askdare-demo]')) return;
    if (!window.askdare) {
      // The queue of docs/styling.md: calls made before the script has loaded wait in it.
      const queue: Askdare = (...call) => {
        queue.q = [...(queue.q ?? []), call];
      };
      window.askdare = queue;
    }
    if (theme || greeting) window.askdare('configure', { theme, greeting });
    const script = document.createElement('script');
    script.src = `/api/chat/widget.js?bot=${encodeURIComponent(bot)}`;
    script.async = true;
    script.dataset['askdareDemo'] = '';
    if (target) {
      script.dataset['mode'] = 'inline';
      script.dataset['target'] = target;
    }
    document.body.append(script);
  }, [bot, target, theme, greeting]);
  return null;
}
