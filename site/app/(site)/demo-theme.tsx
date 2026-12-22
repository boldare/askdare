'use client';

import { createContext, type MouseEvent, type ReactNode, useContext, useState } from 'react';
import { HeroShape } from './_shape/hero-shape';
import type { ShapeTheme } from './_shape/palette';

type Mode = 'bubble' | 'inline';

/** What the page asks the chat for with a theme: a look of the bot, and its greeting. */
interface DemoLook {
  readonly theme: string;
  readonly greeting: string;
}

interface Demo {
  readonly theme: ShapeTheme;
  readonly mode: Mode;
  choose(theme: ShapeTheme): void;
}

const DemoContext = createContext<Demo | undefined>(undefined);

function useDemo(): Demo {
  const demo = useContext(DemoContext);
  if (!demo) throw new Error('The demo page’s switches go inside <DemoTheme>.');
  return demo;
}

const hrefOf = (theme: ShapeTheme, mode: Mode): string =>
  `/?${new URLSearchParams({ theme, mode })}`;

/**
 * The demo page's root and its theme. Choosing one repaints the page, switches the chat's look in
 * place with askdare('configure'), so the conversation and an answer under way go on (ADR-0041),
 * and keeps `?theme=` in the address, so a reload or a copied link opens the same look.
 */
export function DemoTheme({
  initial,
  mode,
  looks,
  children,
}: {
  readonly initial: ShapeTheme;
  readonly mode: Mode;
  readonly looks: Readonly<Record<ShapeTheme, DemoLook>>;
  readonly children: ReactNode;
}) {
  const [theme, setTheme] = useState(initial);
  const choose = (next: ShapeTheme): void => {
    setTheme(next);
    window.history.replaceState(null, '', hrefOf(next, mode) + window.location.hash);
    // ChatScript defines the queue, so a choice made before the chat has loaded waits there.
    window.askdare?.('configure', looks[next]);
  };
  return (
    <DemoContext value={{ theme, mode, choose }}>
      <div className="demo" data-theme={theme} data-mode={mode}>
        {children}
      </div>
    </DemoContext>
  );
}

/** The hero's shape of the chosen theme: a new one each time, since its 3D scene keeps its canvas. */
export function DemoShape({ label }: { readonly label: string }) {
  const { theme } = useDemo();
  return <HeroShape key={theme} theme={theme} label={label} />;
}

/** A link to the page in another theme. A plain click switches in place instead of following it. */
export function ThemeLink({
  theme,
  className,
  label,
  current,
  children,
}: {
  readonly theme: ShapeTheme;
  readonly className?: string;
  readonly label?: string;
  /** Shown instead of the children while this theme is on. */
  readonly current?: string;
  readonly children: ReactNode;
}) {
  const demo = useDemo();
  const active = theme === demo.theme;
  const onClick = (event: MouseEvent): void => {
    // A new tab or window, or a download, is the browser's to open.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!active) demo.choose(theme);
  };
  return (
    <a
      className={className}
      href={hrefOf(theme, demo.mode)}
      aria-current={active ? 'true' : undefined}
      aria-label={label}
      onClick={onClick}
    >
      {active && current ? current : children}
    </a>
  );
}

/** A link to the page with the chat as a bubble or inside it: a page load, in the chosen theme. */
export function ModeLink({
  mode,
  children,
}: {
  readonly mode: Mode;
  readonly children: ReactNode;
}) {
  const demo = useDemo();
  return (
    <a href={hrefOf(demo.theme, mode)} aria-current={mode === demo.mode ? 'true' : undefined}>
      {children}
    </a>
  );
}
