// Mirrors AI Elements' Message without Tailwind or shadcn/ui.
import type { ComponentProps } from 'react';

/** One message, styled by who sent it. */
export function Message({
  from,
  className,
  ...props
}: ComponentProps<'div'> & { readonly from: 'user' | 'assistant' | 'system' }) {
  return <div data-from={from} className={`aie-message ${className ?? ''}`} {...props} />;
}

/** The bubble around a message's parts. */
export function MessageContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={`aie-message-content ${className ?? ''}`} {...props} />;
}
