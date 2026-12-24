'use client';
// Mirrors AI Elements' Conversation without Tailwind or shadcn/ui.

import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';

/** The chat's frame: a labelled region holding the messages and the field. */
export function Conversation({
  label,
  className,
  ...props
}: ComponentProps<'section'> & { readonly label: string }) {
  return (
    <section aria-label={label} className={`aie-conversation ${className ?? ''}`} {...props} />
  );
}

/** The scrolling list of messages, kept at its end while `follow` changes. */
export function ConversationContent({
  follow,
  children,
}: {
  readonly follow: unknown;
  readonly children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `follow` is what changes the content
  useEffect(() => {
    const element = list.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [follow]);
  return (
    <div ref={list} className="aie-conversation-content">
      {children}
    </div>
  );
}
