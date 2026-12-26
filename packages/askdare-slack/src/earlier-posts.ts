import type {
  ChatHandoffReport,
  LiveEarlierConversation,
  LiveEarlierMessage,
} from '@boldare/askdare/next';
import { quoted, requestShows } from './report-text';
import { escapeForSlack, MAX_SLACK_TEXT } from './text';

const header = (index: number, total: number): string =>
  `Earlier in this conversation (${index} of ${total}):`;
/** Room for any post's first line, however many posts there are. */
const HEADER_ROOM = header(99_999, 99_999).length;
/** The longest label line a message can start a post with. */
const LABEL_ROOM = 'Visitor (continued):'.length;

/** Who wrote it, as the request labels the visitor's and the bot's messages. */
const labelOf = (message: LiveEarlierMessage): string =>
  message.role === 'user' ? 'Visitor' : message.author === 'person' ? 'Team' : 'Bot';

/** What the first post says about the messages the thread doesn't hold. */
function leftOutLine(count: number, exact: boolean): string | undefined {
  const some = count === 1 ? '1 earlier message was' : `${count} earlier messages were`;
  if (exact) return count === 0 ? undefined : `${some} left out.`;
  return count === 0 ? 'Earlier messages were left out.' : `More than ${some} left out.`;
}

/** A line's length once escaped, as Slack counts it. */
const escapedLength = (line: string): number => escapeForSlack(line).length;

/**
 * A quoted line in pieces of at most `max` UTF-16 code units once escaped, each starting with `>`.
 * A cut falls between characters, so never inside an entity or a surrogate pair.
 */
function pieces(line: string, max: number): string[] {
  if (escapedLength(line) <= max) return [line];
  const out: string[] = [];
  const mark = '> ';
  let piece = mark;
  let length = escapedLength(mark);
  for (const character of line.slice(mark.length)) {
    const added = escapedLength(character);
    if (length + added > max) {
      out.push(piece);
      piece = mark;
      length = escapedLength(mark);
    }
    piece += character;
    length += added;
  }
  out.push(piece);
  return out;
}

/**
 * The earlier messages of a live chat as Slack posts for the request's thread (ADR-0044, as built
 * in 0.10-l2): the messages the request didn't show, oldest first, each labelled and quoted as the
 * request does. Every post starts with a line of its own, never with "Visitor", and holds at most
 * 4,000 characters after escaping. The first says how many older messages were left out. No posts when
 * the request showed everything.
 */
export function earlierPosts(
  report: ChatHandoffReport,
  messages: readonly LiveEarlierMessage[],
  omitted: LiveEarlierConversation['omitted'],
): string[] {
  const shown = requestShows(report);
  const posted = messages.slice(0, Math.max(0, messages.length - shown));
  // The request's messages that the limits cut are counted in `omitted`, but it shows them.
  const left = Math.max(0, omitted.messages - Math.max(0, shown - messages.length));
  if (posted.length === 0 && left === 0 && omitted.exact) return [];
  const notice = leftOutLine(left, omitted.exact);
  // What a post holds after its first line, and the longest quoted line that still fits in a post
  // of its own, with the notice, a blank line and a label.
  const room = MAX_SLACK_TEXT - HEADER_ROOM;
  const longest = room - (notice ? notice.length + 1 : 0) - 1 - (LABEL_ROOM + 1) - 1;

  const bodies: string[][] = [];
  let body: string[] = notice ? [notice] : [];
  let used = notice ? notice.length + 1 : 0;
  const size = (lines: readonly string[]): number =>
    lines.reduce((sum, line) => sum + escapedLength(line) + 1, 0);
  for (const message of posted) {
    const label = labelOf(message);
    let first = true;
    for (const line of quoted(message.text).flatMap((each) => pieces(each, longest))) {
      let lines = first ? ['', `${label}:`, line] : [line];
      if (used + size(lines) > room) {
        bodies.push(body);
        body = [];
        used = 0;
        lines = ['', first ? `${label}:` : `${label} (continued):`, line];
      }
      body.push(...lines);
      used += size(lines);
      first = false;
    }
  }
  bodies.push(body);
  return bodies.map((lines, index) =>
    escapeForSlack([header(index + 1, bodies.length), ...lines].join('\n')),
  );
}
