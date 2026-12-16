'use client';

import type { ChatConfig } from '@boldare/askdare/next';
import { type ReactElement, useEffect, useRef, useState } from 'react';

const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(container: HTMLElement, options: Readonly<Record<string, unknown>>): string | undefined;
  remove(widgetId: string): void;
}

let loading: Promise<TurnstileApi> | undefined;

/** Turnstile's script, loaded once, when the first challenge is needed. */
const turnstile = (): Promise<TurnstileApi> => {
  const ready = (): TurnstileApi | undefined => (window as { turnstile?: TurnstileApi }).turnstile;
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const api = ready();
    if (api) return resolve(api);
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.onload = () => {
      const loaded = ready();
      if (loaded) resolve(loaded);
      else reject(new Error('Turnstile did not load.'));
    };
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error('Turnstile did not load.'));
    };
    document.head.append(script);
  });
  return loading;
};

interface Waiting {
  readonly resolve: (token: string) => void;
  readonly reject: (error: Error) => void;
}

/**
 * The bot's human check (ADR-0023): `humanToken` for the transport, which shows the Turnstile
 * challenge when a session needs one, and the element that holds it. Nothing for a bot without one.
 */
export function useHumanCheck(
  config: ChatConfig,
  label: string,
): { readonly humanToken?: () => Promise<string>; readonly challenge: ReactElement | null } {
  const [waiting, setWaiting] = useState<Waiting>();
  const [humanToken] = useState(() =>
    config.humanCheck
      ? () => new Promise<string>((resolve, reject) => setWaiting({ resolve, reject }))
      : undefined,
  );
  const container = useRef<HTMLDivElement>(null);
  const check = config.humanCheck;

  useEffect(() => {
    const element = container.current;
    if (!waiting || !check || !element) return;
    let live = true;
    let remove = (): void => {};
    turnstile().then(
      (api) => {
        if (!live) return;
        const id = api.render(element, {
          sitekey: check.siteKey,
          // The server checks the action: the bot's id, at most 32 characters.
          action: config.botId.slice(0, 32),
          callback: (token: string) => {
            setWaiting(undefined);
            waiting.resolve(token);
          },
          'error-callback': () => {
            setWaiting(undefined);
            waiting.reject(new Error('The human check failed.'));
            return true;
          },
          size: 'flexible',
          language: config.widget.locale,
        });
        if (id !== undefined) remove = () => api.remove(id);
      },
      (error: Error) => {
        setWaiting(undefined);
        waiting.reject(error);
      },
    );
    return () => {
      live = false;
      remove();
    };
  }, [waiting, check, config.botId, config.widget.locale]);

  return {
    ...(humanToken ? { humanToken } : {}),
    challenge: waiting ? (
      // biome-ignore lint/a11y/useSemanticElements: a third-party widget's frame, not a form's fieldset
      <div ref={container} role="group" aria-label={label} className="ai-sdk-human-check" />
    ) : null,
  };
}
