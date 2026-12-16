import type { ChatConfig } from '@boldare/askdare/next';

export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string;

/** The bot's texts in the visitor's language, with `{name}` placeholders filled in. */
export const translator =
  (config: ChatConfig): Translate =>
  (key, params = {}) =>
    (config.widget.texts[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) =>
      name in params ? String(params[name]) : match,
    );
