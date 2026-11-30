import type { AttachmentKind } from './files';

/** Longest file name the placeholder quotes. */
const MAX_NAME = 100;

/**
 * What the model reads in place of an attachment whose file is gone (ADR-0037, decision 6): one
 * text for an expired OpenAI file and for a file store's missing file, the same every time, so
 * only the turn that first misses it loses the prompt cache.
 */
export function missingAttachmentText(file: {
  readonly kind: AttachmentKind;
  readonly name?: string | undefined;
}): string {
  // A custom store may hand back any name; keep it on one line and inside its quotes.
  const name = file.name
    ?.replace(/[\p{Cc}"[\]]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
  if (name) return `[Attachment "${name}" is no longer available.]`;
  return file.kind === 'image'
    ? '[An attached image is no longer available.]'
    : '[An attached PDF is no longer available.]';
}
