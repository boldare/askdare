/**
 * Text both ways (ADR-0044, decision 8). Into Slack, the visitor's text, the report's and the
 * replies written in the admin console (ADR-0055) are escaped as Slack documents (`&`, `<` and `>`
 * only), so `<!channel>`, `<@U…>` and `<url|label>` are inert, and posted with `mrkdwn: false`, so
 * `*`, `_`, `~` and backticks stay as typed. Out of Slack, a person's message (Slack's `mrkdwn`)
 * becomes the Markdown the chat renders, everything else escaped.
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

/** Everything that Slack, a mail client or a terminal may show as a new line. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;

/**
 * Runs of what shows as blank or as nothing: spaces, and the fillers and zero-width characters
 * that aren't spaces to a regular expression. The joiner and the variation selectors that emoji
 * are made of stay.
 */
const BLANK_RUN =
  /(?:[\s\u00ad\u115f\u1160\u17b4\u17b5\u180e\u200b\u2060-\u2064\u2800\u3164\uffa0]|\u034f){2,}/g;

/** Control characters, which the chat drops: left in, they could part what it then reads as Markdown. */
const CONTROL = /(?![\t\n\v\f\r\u0085])\p{Cc}/gu;

/** Who wrote it, over the quote in the thread and first in the notification. */
const VISITOR = 'Visitor';
/** The label of a reply written in the admin console, before the colleague's name. */
export const CONSOLE_LABEL = 'From the admin console';
/** The most code points of a colleague's name, as core's `personName` counts them. */
const MAX_NAME = 64;
/** Where a mention's `<!`, `<@` or `<#` is split over two elements. */
const MENTION_START = /(?<=<)(?=[!@#])/;

/** Line breaks and blanks as single spaces. */
const oneLine = (text: string): string =>
  text.replace(LINE_BREAK, ' ').replace(BLANK_RUN, ' ').replace(/\s/g, ' ');

/**
 * A visitor's message as Slack gets it. The thread shows `blocks`: the text in a quote, whose bar
 * Slack draws beside every line, so nothing typed in it can look like one of the add-on's own
 * sentences, which have none. `text` is what notifications and screen readers get instead: on one
 * line, after a label the visitor can't move from the start.
 *
 * A rich text element's `text` is literal, as mentions, links and emoji are elements of their own,
 * so it isn't escaped: an entity would show as typed. Slack's docs don't say so outright, so a
 * mention's `<!`, `<@` or `<#` is also split over two elements, which read the same and hold no
 * whole mention.
 */
export function visitorMessage(message: string): {
  readonly text: string;
  readonly blocks: readonly unknown[];
} {
  return quoted(VISITOR, message);
}

/**
 * A reply written in the admin console as Slack gets it: quoted as the visitor's messages are,
 * under its own label with the colleague's name when there is one. Its Markdown stays as typed.
 */
export function consoleMessage(
  message: string,
  name?: string | undefined,
): { readonly text: string; readonly blocks: readonly unknown[] } {
  const shown = [...oneLine(name ?? '').trim()].slice(0, MAX_NAME).join('').trim();
  return quoted(shown === '' ? CONSOLE_LABEL : `${CONSOLE_LABEL}, by ${shown}`, message);
}

/** The label in bold over a quote with the message, and the one line that stands for both. */
function quoted(
  label: string,
  message: string,
): { readonly text: string; readonly blocks: readonly unknown[] } {
  const lines = message.replace(LINE_BREAK, '\n');
  const shown =
    lines.length <= MAX_SLACK_TEXT
      ? lines
      : `${cutUnits(lines, MAX_SLACK_TEXT - CUT_MARK.length)}${CUT_MARK}`;
  return {
    // Runs of blanks go too: they could wrap a forged sentence onto a line of its own.
    text: slackText(`${label}: ${message.replace(LINE_BREAK, ' ').replace(BLANK_RUN, ' ')}`),
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: label
              .split(MENTION_START)
              .map((text) => ({ type: 'text', text, style: { bold: true } })),
          },
          {
            type: 'rich_text_quote',
            elements: shown
              .split(MENTION_START)
              .map((text) => ({ type: 'text', text, style: { unlink: true } })),
          },
        ],
      },
    ],
  };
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

/**
 * A link's address: only http(s) and mailto, with nothing that ends a Markdown link or autolink
 * early (parentheses, angle brackets, a backslash that would escape the closing parenthesis,
 * spaces).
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

/** One `<…>` of Slack's markup: the text it shows, and the address when it is a safe link. */
interface Reference {
  readonly text: string;
  readonly url?: string | undefined;
  /** A link shown as its own address, with no label of its own. */
  readonly bare?: boolean | undefined;
}

function readReference(inner: string): Reference {
  const bar = inner.indexOf('|');
  const target = bar < 0 ? inner : inner.slice(0, bar);
  const rawLabel = bar < 0 ? undefined : inner.slice(bar + 1);
  const label = rawLabel === undefined ? undefined : decodeEntities(rawLabel).trim() || undefined;
  const named = (prefix: string, fallback: string): Reference => ({
    text: label === undefined ? fallback : label.startsWith(prefix) ? label : `${prefix}${label}`,
  });

  if (target.startsWith('@')) return named('@', '@someone');
  if (target.startsWith('#')) return named('#', '#channel');
  if (target.startsWith('!')) {
    const command = target.slice(1);
    if (command === 'here' || command === 'channel' || command === 'everyone') {
      return { text: `@${command}` };
    }
    if (command.startsWith('subteam^')) return named('@', '@group');
    // `<!date^…|fallback>` and anything Slack adds later: the fallback text, if any.
    return { text: label ?? '' };
  }
  const address = decodeEntities(target);
  const url = markdownUrl(address);
  if (url === undefined || label === undefined || label === address) {
    return { text: label ?? address, url, bare: true };
  }
  // A label that reads as another address would hide where the link goes: show the address.
  if (hostOf(label) !== undefined && hostOf(label) !== hostOf(url)) {
    return { text: address, url, bare: true };
  }
  return { text: label, url };
}

/** The host of text that reads as a web address (`https://…`, `http://…` or `www.…`), if any. */
function hostOf(text: string): string | undefined {
  if (!/^(https?:\/\/|www\.)\S+$/i.test(text)) return undefined;
  try {
    return new URL(/^www\./i.test(text) ? `https://${text}` : text).hostname;
  } catch {
    return undefined;
  }
}

/** Slack's markup as the plain text it shows, for code, where nothing is formatted. */
const plainText = (text: string): string =>
  text.replace(/<([^<>]*)>|&(amp|lt|gt);/g, (whole, inner?: string, entity?: string) =>
    inner !== undefined ? readReference(inner).text : (ENTITIES[entity ?? ''] ?? whole),
  );

/**
 * Literal text as Markdown that shows exactly that text: every character that can start
 * Markdown or HTML inline is escaped with a backslash (`\`, `` ` ``, `*`, `~`, `[`, `]`, `<`,
 * `|`, `&` before what reads as an entity, and `_` unless it sits between two letters or digits,
 * where it can't emphasize), and an address in the text isn't linked. What only counts at a
 * line's start is left to `guardStart`.
 */
const markdownText = (text: string): string =>
  text
    .replace(/[\\`*~[\]<|]/g, '\\$&')
    .replace(/&(?=#?[A-Za-z\d]{1,32};)/g, '\\&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    // Only Slack's `<…>` is a link: a web address in the text is not linked again.
    .replace(/(https?|ftp)(?=:\/\/)|(www)(?=\.)/gi, '$&\\');

/** What would start a block at a line's start: a heading, a quote, a list, a rule or a setext line. */
function guardStart(markdown: string): string {
  if (/^[#>+=-]/.test(markdown)) return `\\${markdown}`;
  return markdown.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

/** A Markdown code span that shows `code` as is. */
function codeSpan(code: string): string {
  const padded = /^\s.*\s$/.test(code) && code.trim() !== '' ? ` ${code} ` : code;
  const fence = '`'.repeat(Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return /^`|`$/.test(padded) ? `${fence} ${padded} ${fence}` : `${fence}${padded}${fence}`;
}

/** One character of a line, or a piece already in Markdown (a link, a mention, a code span). */
type Atom = string | { readonly markdown: string };

/** Slack's emphasis marks and what each becomes: bold, italic and strikethrough. */
const MARKS: ReadonlyMap<string, string> = new Map([
  ['*', '**'],
  ['_', '_'],
  ['~', '~~'],
]);
/** Emphasis nested deeper than this stays as typed. */
const MAX_NESTING = 8;

const isWord = (atom: Atom | undefined): boolean =>
  typeof atom === 'string' && /[\p{L}\p{N}]/u.test(atom);
const isSpace = (atom: Atom | undefined): boolean => typeof atom === 'string' && /\s/u.test(atom);

function atomsOf(line: string): Atom[] {
  const atoms: Atom[] = [];
  // A code span holds something other than spaces. `\s*` before the first such character keeps
  // the match linear: an unclosed backtick costs one pass, not one per split of the text.
  const pattern = /<([^<>]*)>|&(amp|lt|gt);|`(\s*[^`\s][^`]*)`/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    atoms.push(...line.slice(last, match.index));
    last = match.index + match[0].length;
    const [, inner, entity, code] = match;
    if (entity !== undefined) {
      atoms.push(ENTITIES[entity] ?? match[0]);
    } else if (code !== undefined) {
      atoms.push({ markdown: codeSpan(plainText(code)) });
    } else {
      const reference = readReference(inner ?? '');
      const text = markdownText(reference.text.replace(/\s+/g, ' ').trim());
      atoms.push({
        markdown:
          reference.url === undefined
            ? text
            : reference.bare
              ? `<${reference.url}>`
              : `[${text}](${reference.url})`,
      });
    }
  }
  atoms.push(...line.slice(last));
  return atoms;
}

/**
 * One line of Slack's text as inline Markdown. `*bold*`, `_italic_` and `~strike~` count where
 * Slack formats them: the opening mark not after a letter or digit and before something other than
 * a space, the closing one after something other than a space and not before a letter or digit,
 * on the same line. Everything else is escaped.
 */
function inlineMarkdown(line: string): string {
  const atoms = atomsOf(line);
  // For each mark, the first place at or after each index where it can close.
  const closes = new Map<string, Int32Array>();
  for (const mark of MARKS.keys()) {
    const next = new Int32Array(atoms.length + 2).fill(-1);
    for (let index = atoms.length - 1; index >= 1; index--) {
      const closing =
        atoms[index] === mark && !isSpace(atoms[index - 1]) && !isWord(atoms[index + 1]);
      next[index] = closing ? index : (next[index + 1] ?? -1);
    }
    closes.set(mark, next);
  }

  const render = (from: number, to: number, depth: number): string => {
    let out = '';
    let run = '';
    for (let index = from; index < to; index++) {
      const atom = atoms[index];
      if (atom === undefined) continue;
      if (typeof atom !== 'string') {
        // `!` right before a link's `[` would make it an image, which loads a remote picture.
        out += markdownText(run);
        if (atom.markdown.startsWith('[') && out.endsWith('!')) out = `${out.slice(0, -1)}\\!`;
        out += atom.markdown;
        run = '';
        continue;
      }
      const wrap = MARKS.get(atom);
      const next = atoms[index + 1];
      if (
        wrap !== undefined &&
        depth < MAX_NESTING &&
        !isWord(atoms[index - 1]) &&
        index + 1 < to &&
        !isSpace(next) &&
        next !== atom
      ) {
        const close = closes.get(atom)?.[index + 2] ?? -1;
        if (close !== -1 && close < to) {
          out += `${markdownText(run)}${wrap}${render(index + 1, close, depth + 1)}${wrap}`;
          run = '';
          index = close;
          continue;
        }
      }
      run += atom;
    }
    return out + markdownText(run);
  };
  return render(0, atoms.length, 0);
}

interface ListItem {
  readonly level: number;
  readonly number: string | undefined;
  readonly markdown: string;
}

type Block =
  | { readonly kind: 'lines'; readonly lines: string[] }
  | { readonly kind: 'list'; readonly items: ListItem[]; readonly indents: number[] }
  | { readonly kind: 'quote'; readonly blocks: Block[] }
  | { readonly kind: 'code'; readonly code: string };

/** A bulleted item as Slack writes a list: `•`, then `◦` and `▪` when nested. */
const BULLET = /^([ \t\u00a0]*)[•◦▪▫‣⁃]\ufe0e?[ \t\u00a0]+(.*)$/u;
const NUMBERED = /^([ \t\u00a0]*)(\d{1,9})\.[ \t\u00a0]+(.*)$/;
/** A quoted line, `> …`, which Slack sends with its `>` escaped. */
const QUOTE = /^[ \t]*&gt;[ \t]?(.*)$/;
/** `>>>`: the rest of the message is quoted. */
const QUOTE_REST = /^[ \t]*&gt;&gt;&gt;[ \t]?/;

const indentWidth = (indent: string): number =>
  [...indent].reduce((width, character) => width + (character === '\t' ? 4 : 1), 0);

/** Slack's lines, outside code blocks, as blocks. Quotes don't nest, as in Slack. */
function parseLines(lines: readonly string[], quoted: boolean): Block[] {
  const blocks: Block[] = [];
  let broken = true;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (!quoted && QUOTE_REST.test(line)) {
      const rest = [line.replace(QUOTE_REST, ''), ...lines.slice(index + 1)];
      blocks.push({ kind: 'quote', blocks: parseLines(rest, true) });
      break;
    }
    if (!quoted && QUOTE.test(line)) {
      const quote: string[] = [];
      for (; index < lines.length; index++) {
        const match = QUOTE.exec(lines[index] ?? '');
        if (!match || QUOTE_REST.test(lines[index] ?? '')) break;
        quote.push(match[1] ?? '');
      }
      index -= 1;
      blocks.push({ kind: 'quote', blocks: parseLines(quote, true) });
      broken = true;
      continue;
    }
    const previous = blocks.at(-1);
    const bullet = BULLET.exec(line);
    // Slack numbers a list from 1, so `2024. was a good year` on its own stays text.
    const found = bullet ? null : NUMBERED.exec(line);
    const numbered = found && (found[2] === '1' || previous?.kind === 'list') ? found : null;
    const item = bullet ?? numbered;
    if (item) {
      const list =
        previous?.kind === 'list'
          ? previous
          : { kind: 'list' as const, items: [] as ListItem[], indents: [] as number[] };
      if (list !== previous) blocks.push(list);
      const width = indentWidth(item[1] ?? '');
      while (list.indents.length > 0 && width < (list.indents.at(-1) ?? 0)) list.indents.pop();
      if (list.indents.length === 0 || width > (list.indents.at(-1) ?? 0)) list.indents.push(width);
      list.items.push({
        level: list.indents.length - 1,
        number: numbered ? numbered[2] : undefined,
        markdown: inlineMarkdown((bullet ? bullet[2] : numbered?.[3]) ?? '').trim(),
      });
      broken = false;
      continue;
    }
    const markdown = inlineMarkdown(line.trim());
    if (markdown === '') {
      // A blank line ends a paragraph; a list goes on past it, as Slack shows it.
      if (line.trim() === '') broken = true;
      continue;
    }
    if (!broken && previous?.kind === 'lines') {
      previous.lines.push(markdown);
    } else {
      blocks.push({ kind: 'lines', lines: [markdown] });
    }
    broken = false;
  }
  return blocks;
}

function serialize(block: Block): string {
  switch (block.kind) {
    case 'lines':
      // Two spaces before a line break keep Slack's line breaks in the chat.
      return block.lines.map(guardStart).join('  \n');
    case 'list': {
      // Each level is indented to its parent's content, so it nests and never becomes code.
      const columns: number[] = [];
      return block.items
        .map((item) => {
          const indent = item.level === 0 ? 0 : (columns[item.level - 1] ?? 0);
          const marker = item.number === undefined ? '-' : `${item.number}.`;
          columns[item.level] = indent + marker.length + 1;
          columns.length = item.level + 1;
          return `${' '.repeat(indent)}${marker} ${guardStart(item.markdown)}`.trimEnd();
        })
        .join('\n');
    }
    case 'quote':
      return block.blocks
        .map(serialize)
        .join('\n\n')
        .split('\n')
        .map((line) => (line === '' ? '>' : `> ${line}`))
        .join('\n');
    case 'code': {
      const longest = Math.max(0, ...(block.code.match(/`+/g) ?? []).map((run) => run.length));
      const fence = '`'.repeat(Math.max(3, longest + 1));
      return `${fence}\n${block.code}\n${fence}`;
    }
  }
}

/** Slack's message as blocks: code blocks (```` ``` ````) first, then the lines around them. */
function parse(text: string): Block[] {
  const blocks: Block[] = [];
  let last = 0;
  for (const match of text.matchAll(/```([\s\S]*?)```/g)) {
    blocks.push(...parseLines(text.slice(last, match.index).split('\n'), false));
    const code = plainText(match[1] ?? '').replace(/^\n|\n$/g, '');
    if (code.trim() !== '') blocks.push({ kind: 'code', code });
    last = match.index + match[0].length;
  }
  blocks.push(...parseLines(text.slice(last).split('\n'), false));
  return blocks;
}

/** Within `max` code units: at a line's end when one is near, so no link or emphasis is cut. */
function cutMarkdown(markdown: string, max: number): string {
  if (markdown.length <= max) return markdown;
  const newline = markdown.lastIndexOf('\n', max);
  if (newline > max / 2) return markdown.slice(0, newline);
  // Not ending on half an escape.
  return cutUnits(markdown, max).replace(/(?<!\\)\\((?:\\\\)*)$/, '$1');
}

/**
 * A person's message from Slack (its `mrkdwn`) as the Markdown the chat renders: `*bold*`,
 * `_italic_`, `~strike~`, `` `code` ``, ```` ```code blocks``` ````, `> quotes`, `•` and `1.`
 * lists, and line breaks. `<url|label>` becomes `[label](url)` and `<url>` an autolink, for
 * http(s) and mailto only; user, channel, group and special mentions become plain text; Slack's
 * `&amp;`, `&lt;` and `&gt;` are decoded. Every other character that Markdown or HTML would read
 * is escaped, so it shows as typed. Cut at 4,000 UTF-16 code units. The chat still renders it
 * through its Markdown sanitizer (no raw HTML, its link allowlist). Undefined when nothing is left.
 */
export function fromSlack(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  // A link's label can hold a line break: keep each `<…>` on one line.
  const lines = text
    .replace(CONTROL, '')
    .replace(/\r\n?/g, '\n')
    .replace(/<[^<>]*>/g, (reference) => reference.replace(/\n/g, ' '));
  const markdown = parse(lines)
    .map(serialize)
    .filter((block) => block.trim() !== '')
    .join('\n\n');
  const cut = cutMarkdown(markdown.trim(), MAX_LIVE_TEXT).trim();
  return cut === '' ? undefined : cut;
}
