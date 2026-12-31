/** @jsxImportSource preact */
/**
 * Small pieces every view uses: icons, status badges, notices and the words for errors. Everything
 * here renders text nodes; nothing takes HTML.
 */
import { type ComponentChildren, type FunctionComponent, h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { shortTime } from '../times/format';
import type { ResolvedTimes } from '../times/options';
import { ConsoleError } from './api';

type MarkdownView = FunctionComponent<{ readonly text: string }>;
interface Renderer {
  readonly Markdown: MarkdownView;
  readonly safeUrl: (url: string) => string;
}
let renderer: Renderer | undefined;
let loading: Promise<Renderer> | undefined;
/** Everything on screen waiting for the renderer, told when any load of it succeeds. */
const waiting = new Set<(ready: Renderer) => void>();

/** Loads the chunk, unless a load is under way; a failed load lets the next call try again. */
function load(): void {
  loading ??= import('./markdown').then((module) => {
    renderer = { Markdown: module.Markdown as unknown as MarkdownView, safeUrl: module.safeUrl };
    for (const notify of waiting) notify(renderer);
    return renderer;
  });
  loading.catch(() => {
    loading = undefined;
  });
}

/**
 * The chat's own Markdown renderer and link allowlist (src/react/markdown.tsx), loaded on first
 * use from their own chunk (./markdown.ts). Undefined until then. If a load fails, what is on
 * screen stays plain text until a later load (by the next answer) succeeds, then all of it renders.
 */
function useRenderer(): Renderer | undefined {
  const [loaded, setLoaded] = useState(() => renderer);
  useEffect(() => {
    if (loaded) return;
    waiting.add(setLoaded);
    load();
    return () => {
      waiting.delete(setLoaded);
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

/** A view from a chunk of its own: how to load it, and the component once loaded. */
export interface LazyView<P> {
  readonly load: () => Promise<FunctionComponent<P>>;
  loaded?: FunctionComponent<P> | undefined;
  loading?: Promise<FunctionComponent<P>> | undefined;
}

/** A view that loads its chunk the first time it shows. */
export const lazyView = <P,>(load: () => Promise<FunctionComponent<P>>): LazyView<P> => ({ load });

/**
 * Shows a view from a chunk of its own, loaded the first time it shows, so the page stays within
 * its budget: a spinner until then, and a notice if the chunk can't be loaded (the next showing
 * tries again).
 */
export function Lazy<P extends object>(props: { readonly view: LazyView<P>; readonly props: P }) {
  const { view } = props;
  const [component, setComponent] = useState(() => view.loaded);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per showing
  useEffect(() => {
    if (component) return;
    let live = true;
    view.loading ??= view.load().then((loaded) => {
      view.loaded = loaded;
      return loaded;
    });
    view.loading.then(
      (loaded) => live && setComponent(() => loaded),
      () => {
        view.loading = undefined;
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  if (component) return h(component, props.props);
  return failed ? (
    <ErrorNotice>This part of the console could not be loaded. Reload the page.</ErrorNotice>
  ) : (
    <Spinner label="Loading…" />
  );
}

export type CheckStatus = 'ok' | 'warn' | 'fail';

/** One set of line icons: 24 px grid, 2 px round strokes, drawn as single paths. */
const PATHS = {
  ok: 'M5 12.5l4.2 4.2L19 7',
  warn: 'M12 8v5m0 3.5v.5',
  fail: 'M7 7l10 10M17 7L7 17',
  back: 'M15 6l-6 6 6 6',
  down: 'M6 9l6 6 6-6',
  send: 'M5 12h13m-5-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  eye: 'M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff:
    'M3 3l18 18M10.6 5.1Q11.3 5 12 5c6 0 9.5 7 9.5 7a16 16 0 0 1-2.6 3.5M6.6 6.6A16 16 0 0 0 2.5 12S6 19 12 19a9 9 0 0 0 5.2-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  signOut: 'M9 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3M15 16l4-4-4-4M19 12H9',
  play: 'M8 5.5v13l10.5-6.5z',
  again: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4.5H15',
  bots: 'M12 4v3M6 7h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM9 12v1.5M15 12v1.5',
  doctor: 'M3 12h4l2.5-6 5 12 2.5-6h4',
  chat: 'M20.5 12a8.5 8.5 0 0 1-12.4 7.6L3.5 20.5l1-4.4A8.5 8.5 0 1 1 20.5 12z',
  inbox: 'M3.5 13h5l1.5 3h4l1.5-3h5M3.5 13 6 5h12l2.5 8v6h-17z',
  chart: 'M4 20h16M7 16v-5M12 16V6M17 16v-8',
  doc: 'M6 3h8.5L19 7.5V21H6zM14 3v5h5M9 13h7M9 17h5',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  gauge: 'M5 18a9 9 0 1 1 14 0M12 13.5l4-4.5',
  shield: 'M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z',
  lock: 'M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21a7.5 7.5 0 0 1 15 0',
  form: 'M9 3.5h6v3H9zM9 5H6v16h12V5h-3M9 12h6M9 16h4',
  clip: 'M20 11.5l-8.2 8.2a5 5 0 0 1-7-7l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.6 1.6 0 0 1-2.3-2.3l7.6-7.6',
  mic: 'M9 5.5a3 3 0 0 1 6 0V11a3 3 0 0 1-6 0zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21',
  book: 'M4.5 5.5a2.5 2.5 0 0 1 2.5-2.5h12.5v15H7a2.5 2.5 0 0 0-2.5 2.5zM4.5 20A1 1 0 0 0 7 21h12.5v-3',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
} as const;

export type IconName = keyof typeof PATHS;

/** A line icon, decorative: whatever it means is also said in text. */
export function Icon(props: { readonly name: IconName; readonly class?: string }) {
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

/** An icon in a soft tile, before a section's or a group's name. */
export function TileIcon(props: { readonly name: IconName }) {
  return (
    <span class="ac-section-icon">
      <Icon name={props.name} />
    </span>
  );
}

export function Empty(props: {
  readonly title: string;
  readonly icon?: IconName;
  readonly children?: ComponentChildren;
}) {
  return (
    <div class="ac-empty">
      {props.icon && (
        <span class="ac-empty-icon">
          <Icon name={props.icon} />
        </span>
      )}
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
/**
 * A time of day on the clock `admin.console.times` sets, under messages and on a live chat's lines.
 * The Live chunk takes it from here, so the page and its chunks keep one shared chunk.
 */
export const formatClock = (at: number, clock: ResolvedTimes['clock'] = 'auto'): string =>
  shortTime(at, 'en', clock);

/** `maxOutputTokens` → "Max output tokens"; keys that aren't camelCase stay as they are. */
export function humanize(key: string): string {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(key)) return key;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\b(?:ip|id|url|ai)\b/g, (word) => word.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}
