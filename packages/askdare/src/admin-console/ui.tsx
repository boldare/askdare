/** @jsxImportSource preact */
/**
 * Small pieces every view uses: icons, status badges, notices and the words for errors. Everything
 * here renders text nodes; nothing takes HTML.
 */
import type { ComponentChildren, FunctionComponent } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ConsoleError } from './api';

type MarkdownView = FunctionComponent<{ readonly text: string }>;
interface Renderer {
  readonly Markdown: MarkdownView;
  readonly safeUrl: (url: string) => string;
}
let renderer: Renderer | undefined;
let loading: Promise<Renderer> | undefined;

/**
 * The chat's own Markdown renderer and link allowlist (src/react/markdown.tsx), loaded on first
 * use from their own chunk (./markdown.ts). Undefined until then; if the chunk can't load, it stays
 * undefined and the next use tries again.
 */
function useRenderer(): Renderer | undefined {
  const [loaded, setLoaded] = useState(() => renderer);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    loading ??= import('./markdown').then((module) => {
      renderer = {
        Markdown: module.Markdown as unknown as MarkdownView,
        safeUrl: module.safeUrl,
      };
      return renderer;
    });
    loading.then(
      (ready) => live && setLoaded(ready),
      () => {
        loading = undefined;
      },
    );
    return () => {
      live = false;
    };
  }, [loaded]);
  return loaded;
}

/**
 * An answer, through the chat's Markdown renderer: marked only tokenizes and each token becomes an
 * element, so HTML in an answer is dropped, links are http(s) or mailto only and images never load
 * (ADR-0004). Plain text while the renderer loads, or if it can't.
 */
export function Markdown(props: { readonly text: string }) {
  const loaded = useRenderer();
  return loaded ? <loaded.Markdown text={props.text} /> : <p class="ac-plain">{props.text}</p>;
}

/** A source: a link through the chat renderer's own allowlist once it has loaded, else its title. */
export function SourceLink(props: { readonly title: string; readonly url?: string | undefined }) {
  const href = useRenderer()?.safeUrl(props.url ?? '') ?? '';
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {props.title}
    </a>
  ) : (
    props.title
  );
}

export type CheckStatus = 'ok' | 'warn' | 'fail';

const PATHS: Readonly<Record<string, string>> = {
  ok: 'M5 12.5l4.2 4.2L19 7',
  warn: 'M12 8v5m0 3.5v.5',
  fail: 'M7 7l10 10M17 7L7 17',
  info: 'M12 11v6m0-9.5v.5',
  chevron: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  send: 'M5 12h13m-5-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
};

/** A line icon, decorative: whatever it means is also said in text. */
export function Icon(props: { readonly name: keyof typeof PATHS; readonly class?: string }) {
  return (
    <svg
      class={`ac-icon${props.class ? ` ${props.class}` : ''}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}

const STATUS_LABEL: Readonly<Record<CheckStatus, string>> = {
  ok: 'OK',
  warn: 'Warning',
  fail: 'Failed',
};

/** A check's status as an icon and a word, colored by status. */
export function StatusBadge(props: { readonly status: CheckStatus }) {
  return (
    <span class={`ac-status ac-status-${props.status}`}>
      <Icon name={props.status} />
      {STATUS_LABEL[props.status]}
    </span>
  );
}

export function Spinner(props: { readonly label?: string }) {
  return (
    <span class="ac-spinner" role={props.label ? 'status' : undefined}>
      <span class="ac-spinner-ring" aria-hidden="true" />
      {props.label}
    </span>
  );
}

/** An error the person should read: announced to screen readers when it appears. */
export function ErrorNotice(props: { readonly children: ComponentChildren }) {
  return (
    <p class="ac-notice ac-notice-error" role="alert">
      <Icon name="fail" />
      <span>{props.children}</span>
    </p>
  );
}

export function Empty(props: { readonly title: string; readonly children?: ComponentChildren }) {
  return (
    <div class="ac-empty">
      <p class="ac-empty-title">{props.title}</p>
      {props.children}
    </div>
  );
}

/**
 * What went wrong, in words that say what to do and nothing about the server's internals. A
 * playground turn's own error events carry the server's explanation and are shown as they come.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof ConsoleError)) {
    return 'The server could not be reached. Check your connection and try again.';
  }
  switch (error.code) {
    case 'rate_limited':
      return 'Too many requests right now. Wait a minute, then try again.';
    case 'unauthorized':
    case 'session_expired':
      return 'Your session has ended. Sign in again.';
    case 'not_found':
      return 'That is no longer available. It may have been deleted, or the page has been open too long: sign in again.';
    case 'invalid_input':
      return error.message;
    case 'bot_unavailable':
      return 'The console is unavailable right now. The server’s logs say why.';
    default:
      return 'Something went wrong on the server. Try again; the server’s logs have the details.';
  }
}

// In English, as the rest of the console; in the owner's own time zone.
const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const NUMBER = new Intl.NumberFormat('en');

export const formatDate = (at: number): string => DATE.format(at);
export const formatNumber = (value: number): string => NUMBER.format(value);

/** `maxOutputTokens` → "Max output tokens"; keys that aren't camelCase stay as they are. */
export function humanize(key: string): string {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(key)) return key;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\b(?:ip|id|url|ai)\b/g, (word) => word.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}
