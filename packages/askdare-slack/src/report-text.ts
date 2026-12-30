import type { ChatHandoffReport } from '@boldare/askdare/next';
import { escapeForSlack, MAX_SLACK_TEXT, slackText } from './text';

const REASONS: Readonly<Record<ChatHandoffReport['reason'], string>> = {
  visitor_asked: 'the visitor asked for a person',
  cannot_help: 'the bot could not help',
  complaint: 'a complaint',
  sensitive: 'a sensitive topic',
  sales: 'a sales question',
};

/** Everything that a mail client, a help desk or a terminal may show as a new line. */
const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

const oneLine = (value: string): string =>
  value
    .split(LINE_BREAK)
    .filter((line) => line !== '')
    .join(' ')
    .trim();

/**
 * Text that askdare didn't write, with a mark on every line, so none of it can pass for a heading,
 * a field or another message of the report.
 */
export const quoted = (value: string, indent = ''): string[] =>
  value.split(LINE_BREAK).map((line) => `${indent}>${line === '' ? '' : ` ${line}`}`);

/** Adds a field on one line, or its lines quoted under its name, set off from the next field. */
function addField(lines: string[], name: string, value: string): void {
  if (lines.at(-1)?.startsWith('  >')) lines.push('');
  if (LINE_BREAK.test(value)) lines.push(`  ${name}:`, ...quoted(value, '  '));
  else lines.push(`  ${name}: ${value}`);
}

/** The contact's heading. A signed-in user's own address comes from your app, not a form. */
const contactHeading = ({ contact, identity }: ChatHandoffReport): string =>
  Object.keys(contact ?? {}).join() === 'email' && contact?.['email'] === identity?.email
    ? 'Contact details:'
    : 'Contact details (typed by the visitor, not verified):';

/** The thread's first reply in a live chat: what the team does there. */
export const INSTRUCTIONS =
  'Reply in this thread to chat with the visitor. Only text reaches them: files, edits and deletions don’t. React with ✅ to any message here to end the chat. Every post here that starts with “Visitor” is the visitor’s, to its end; this app’s other posts are askdare’s.';

/** The last line of a one-way post: nothing in its thread reaches the visitor. */
function oneWayLine(report: ChatHandoffReport): string {
  const email = report.contact?.['email'] ?? report.identity?.email;
  return typeof email === 'string' && email.trim() !== ''
    ? `Replies here don’t reach the visitor. Write to them at ${oneLine(email)}.`
    : 'Replies here don’t reach the visitor, who left no email address.';
}

function lines(report: ChatHandoffReport, live: boolean, dropped: number): string[] {
  const out = [
    report.missedId !== undefined
      ? 'A visitor left a message after a live chat nobody joined.'
      : live
        ? 'A visitor wants to chat with a person.'
        : report.available
          ? 'A visitor asked to talk to a person.'
          : 'A visitor left a message while nobody was available.',
    '',
    `Bot: ${report.bot}`,
    `Reason: ${REASONS[report.reason]}`,
    `Requested by: ${report.trigger === 'visitor' ? 'the visitor (button)' : 'the bot'}`,
    `Language: ${report.locale}`,
    `Time: ${new Date(report.createdAt).toISOString()}`,
    `Handoff ID: ${report.id}`,
    ...(report.missedId === undefined
      ? []
      : [`Handoff ID of the missed chat: ${oneLine(report.missedId)}`]),
    `Visitor: ${report.visitor}`,
  ];
  if (report.identity) {
    const { id, name, email } = report.identity;
    out.push('', 'Signed-in user:');
    addField(out, 'ID', id);
    if (name) addField(out, 'Name', name);
    if (email) addField(out, 'Email', email);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    out.push('', contactHeading(report));
    for (const [name, value] of contact) {
      addField(out, name, typeof value === 'boolean' ? (value ? 'yes' : 'no') : value);
    }
  }
  if (report.summary) out.push('', 'Summary from the bot:', ...quoted(report.summary));
  const transcript = report.transcript ?? [];
  if (transcript.length > 0) {
    out.push('', 'Conversation:');
    if (dropped > 0) {
      out.push(
        `(${dropped} earlier ${dropped === 1 ? 'message' : 'messages'} left out to fit Slack's limit.)`,
      );
    }
    for (const message of transcript.slice(dropped)) {
      out.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', ...quoted(message.text));
    }
  }
  if (!live) out.push('', oneWayLine(report));
  return out;
}

/**
 * The request as one plain-text Slack message, escaped, within 4,000 characters so Slack never
 * splits it: the oldest messages of a transcript are left out first, and the text is cut only
 * when that isn't enough. It holds what the bot's `content` allows (ADR-0030) and no conversation
 * ID, which stays sealed in the message's metadata (ADR-0044, decision 5).
 */
export function reportText(report: ChatHandoffReport, live: boolean): string {
  const dropped = fitting(report, live);
  if (dropped !== undefined) return escapeForSlack(lines(report, live, dropped).join('\n'));
  const messages = report.transcript?.length ?? 0;
  return slackText(lines(report, live, messages).join('\n'), MAX_SLACK_TEXT);
}

/**
 * How many of the transcript's newest messages a live request shows: none when even the request
 * without them is cut.
 */
export function requestShows(report: ChatHandoffReport): number {
  const dropped = fitting(report, true);
  return dropped === undefined ? 0 : (report.transcript?.length ?? 0) - dropped;
}

/** The fewest oldest messages the request leaves out to fit, or undefined when none is enough. */
function fitting(report: ChatHandoffReport, live: boolean): number | undefined {
  const messages = report.transcript?.length ?? 0;
  for (let dropped = 0; dropped <= messages; dropped++) {
    const text = escapeForSlack(lines(report, live, dropped).join('\n'));
    if (text.length <= MAX_SLACK_TEXT) return dropped;
  }
  return undefined;
}
