/** Backslash, code, emphasis, links and images, HTML and quotes, strikethrough, tables. */
const INLINE = /[\\`*_[\]<>~|]/g;
/** A heading starts a line, after at most three spaces. */
const HEADING = /^( {0,3})#/gm;

/**
 * Zendesk renders Markdown in a comment an agent writes, and the note is written with the
 * OAuth client's agent's token. Escaping keeps a link, an image, HTML or emphasis in text from
 * the visitor, the model or the signed-in user as the text it was typed as.
 */
export const escapeMarkdown = (text: string): string =>
  text.replace(INLINE, '\\$&').replace(HEADING, '$1\\#');
