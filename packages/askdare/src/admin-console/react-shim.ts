/**
 * What the chat's Markdown renderer (src/react/markdown.tsx) takes from React, from Preact itself,
 * so the console doesn't carry Preact's whole compat layer (ADR-0032's 30 KB budget). Preact's
 * `Component` handles `getDerivedStateFromError`; `memo` only skips re-renders, so here it is the
 * component itself: an answer's blocks re-render while it streams, which a console can afford.
 */
export { Component } from 'preact';
export { useRef } from 'preact/hooks';

export function memo<T>(component: T): T {
  return component;
}
