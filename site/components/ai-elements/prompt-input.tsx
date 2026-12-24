'use client';
// Mirrors AI Elements' PromptInput without Tailwind or shadcn/ui.

import { type FormEvent, type KeyboardEvent, useId, useState } from 'react';

/** The labelled message field and its Send button. Enter sends, Shift+Enter adds a line. */
export function PromptInput({
  label,
  placeholder,
  sendLabel,
  disabled,
  onSend,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly sendLabel: string;
  readonly disabled: boolean;
  readonly onSend: (text: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const send = (): void => {
    const message = text.trim();
    if (!message || disabled) return;
    onSend(message);
    setText('');
  };
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };
  return (
    <form className="aie-prompt-input" onSubmit={onSubmit}>
      <label htmlFor={id} className="aie-visually-hidden">
        {label}
      </label>
      <textarea
        id={id}
        rows={2}
        value={text}
        placeholder={placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="submit" disabled={disabled || !text.trim()}>
        {sendLabel}
      </button>
    </form>
  );
}
