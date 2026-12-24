/** Backslash, code, emphasis, links and images, HTML and quotes, strikethrough, tables. */
const INLINE = /[\\`*_[\]<>~|]/g;
/** A heading starts a line, after at most three spaces. */
const HEADING = /^( {0,3})#/gm;

/**
 * Without a requester, the ticket belongs to the OAuth client's agent and Zendesk renders the
 * note as Markdown (live test, 2026-12-16). Escaping keeps a link, an image, HTML or emphasis in
 * text from the visitor, the model or the signed-in user as the text it was typed as.
 */
export const escapeMarkdown = (text: string): string =>
  text.replace(INLINE, '\\$&').replace(HEADING, '$1\\#');
