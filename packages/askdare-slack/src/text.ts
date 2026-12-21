/**
 * Text both ways (ADR-0044, decision 8). Into Slack, the visitor's and the report's text is escaped
 * as Slack documents (`&`, `<` and `>` only), so `<!channel>`, `<@U…>` and `<url|label>` are inert.
 * Out of Slack, a person's message becomes plain Markdown for the chat's sanitizer.
 */

/** Slack's recommended limit for a message's `text`; longer text is split into several messages. */
export const MAX_SLACK_TEXT = 4000;
/** The longest message a person's text becomes in the chat, as core's protocol counts it. */
export const MAX_LIVE_TEXT = 4000;

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>' };
const CUT_MARK = '…';

/** `&`, `<` and `>` as Slack's entities, and nothing else. */
export const escapeForSlack = (text: string): string =>
  text.replace(/[&<>]/g, (character) => ESCAPES[character] ?? character);

/**
 * The text escaped for Slack within `max` UTF-16 code units. A longer text is cut before the
 * character that doesn't fit, never inside an entity or a surrogate pair, and ends with `…`.
 */
export function slackText(text: string, max: number = MAX_SLACK_TEXT): string {
  const escaped = escapeForSlack(text);
  if (escaped.length <= max) return escaped;
  let length = 0;
  let out = '';
  for (const character of text) {
    const piece = ESCAPES[character] ?? character;
    if (length + piece.length > max - CUT_MARK.length) break;
    out += piece;
    length += piece.length;
  }
  return `${out}${CUT_MARK}`;
}

/** Cut at `max` UTF-16 code units, never inside a surrogate pair. */
function cutUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

const decodeEntities = (text: string): string =>
  text.replace(/&(amp|lt|gt);/g, (whole, name: string) => ENTITIES[name] ?? whole);

/** A link's label as Markdown text: on one line, with its brackets and backslashes escaped. */
const markdownLabel = (label: string): string =>
  label
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]]/g, (character) => `\\${character}`);

/**
 * A link's address for `[label](url)`: only http(s) and mailto, with nothing that ends it early
 * (parentheses, angle brackets, a backslash that would escape the closing parenthesis, spaces).
 */
function markdownUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return undefined;
  return parsed.href.replace(
    /[()<>\\\s]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** One `<…>` of Slack's markup, as plain text or a Markdown link. */
function fromToken(inner: string): string {
  const bar = inner.indexOf('|');
  const target = bar < 0 ? inner : inner.slice(0, bar);
  const rawLabel = bar < 0 ? undefined : inner.slice(bar + 1);
  const label = rawLabel === undefined ? undefined : decodeEntities(rawLabel).trim() || undefined;
  const named = (prefix: string, fallback: string): string =>
    label === undefined ? fallback : label.startsWith(prefix) ? label : `${prefix}${label}`;

  if (target.startsWith('@')) return named('@', '@someone');
  if (target.startsWith('#')) return named('#', '#channel');
  if (target.startsWith('!')) {
    const command = target.slice(1);
    if (command === 'here' || command === 'channel' || command === 'everyone') return `@${command}`;
    if (command.startsWith('subteam^')) return named('@', '@group');
    // `<!date^…|fallback>` and anything Slack adds later: the fallback text, if any.
    return label ?? '';
  }
  const url = markdownUrl(decodeEntities(target));
  if (url === undefined) return label ?? decodeEntities(target);
  if (label === undefined || label === decodeEntities(target)) return url;
  return `[${markdownLabel(label)}](${url})`;
}

/**
 * A person's message from Slack as plain Markdown: `<url|label>` becomes `[label](url)` and
 * `<url>` the address, for http(s) and mailto only; user, channel, group and special mentions
 * become plain text; Slack's `&amp;`, `&lt;` and `&gt;` are decoded. Cut at 4,000 UTF-16 code
 * units. The chat still renders it through its Markdown sanitizer (no raw HTML, its link
 * allowlist). Undefined when nothing is left.
 */
export function fromSlack(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  // Slack escapes a literal `<` and `>` in what people type, so every `<…>` is its markup.
  const converted = text.replace(
    /<([^<>]*)>|&(amp|lt|gt);/g,
    (whole, inner?: string, entity?: string) => {
      if (inner !== undefined) return fromToken(inner);
      return entity === undefined ? whole : (ENTITIES[entity] ?? whole);
    },
  );
  const cut = cutUnits(converted.trim(), MAX_LIVE_TEXT).trim();
  return cut === '' ? undefined : cut;
}
