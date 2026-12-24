import type { ChatHandoffReport } from '@boldare/askdare/next';

/** Under HubSpot's 65,536 characters per property value, in UTF-16 code units. */
export const MAX_CONTENT_LENGTH = 60_000;

const REASONS: Readonly<Record<ChatHandoffReport['reason'], string>> = {
  visitor_asked: 'the visitor asked for a person',
  cannot_help: 'the bot could not help',
  complaint: 'a complaint',
  sensitive: 'a sensitive topic',
  sales: 'a sales question',
};
const CUT_NOTE = '(Older messages were cut.)';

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
const quoted = (value: string, indent = ''): string[] =>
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

/** Fixed text with the bot and the reason, on one line. */
export function ticketSubject(report: ChatHandoffReport): string {
  return oneLine(`Handoff request from ${report.bot}: ${REASONS[report.reason]}`);
}

function render(report: ChatHandoffReport, email: string | undefined, skipped: number): string {
  const lines = [
    report.available
      ? 'A visitor asked to talk to a person.'
      : 'A visitor left a message while nobody was available.',
    '',
    `Bot: ${report.bot}`,
    `Reason: ${REASONS[report.reason]}`,
    `Requested by: ${report.trigger === 'visitor' ? 'the visitor (button)' : 'the bot'}`,
    `Language: ${report.locale}`,
    `Time: ${new Date(report.createdAt).toISOString()}`,
    `Handoff ID: ${report.id}`,
    `Conversation ID: ${report.conversationId}`,
    `Visitor: ${report.visitor}`,
  ];
  if (report.identity) {
    const { id, name, email: identityEmail } = report.identity;
    lines.push('', 'Signed-in user:');
    addField(lines, 'ID', id);
    if (name) addField(lines, 'Name', name);
    if (identityEmail) addField(lines, 'Email', identityEmail);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    lines.push('', contactHeading(report));
    for (const [name, value] of contact) {
      addField(lines, name, typeof value === 'boolean' ? (value ? 'yes' : 'no') : value);
    }
  }
  if (report.summary) lines.push('', 'Summary from the bot:', ...quoted(report.summary));
  const transcript = report.transcript ?? [];
  if (transcript.length > 0) {
    lines.push('', 'Conversation:');
    if (skipped > 0) lines.push(CUT_NOTE);
    for (const message of transcript.slice(skipped)) {
      lines.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', ...quoted(message.text));
    }
  }
  lines.push(
    '',
    email
      ? `Answer the visitor by email from this ticket, at ${email}.`
      : 'The visitor left no email address.',
  );
  return lines.join('\n');
}

/**
 * The ticket's description as plain text: the report's fields, the contact details, and the
 * summary and messages the bot's `content` allows. Over the cap, the oldest messages go first.
 */
export function ticketContent(report: ChatHandoffReport, email: string | undefined): string {
  const messages = report.transcript?.length ?? 0;
  let text = render(report, email, 0);
  for (let skipped = 1; text.length > MAX_CONTENT_LENGTH && skipped <= messages; skipped += 1) {
    text = render(report, email, skipped);
  }
  if (text.length <= MAX_CONTENT_LENGTH) return text;
  const code = text.charCodeAt(MAX_CONTENT_LENGTH - 1);
  // A high surrogate at the end would be half of a pair.
  return text.slice(
    0,
    code >= 0xd800 && code <= 0xdbff ? MAX_CONTENT_LENGTH - 1 : MAX_CONTENT_LENGTH,
  );
}
