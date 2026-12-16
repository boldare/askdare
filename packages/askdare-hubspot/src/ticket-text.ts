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

const oneLine = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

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
    lines.push('', 'Signed-in user:', `  ID: ${id}`);
    if (name) lines.push(`  Name: ${name}`);
    if (identityEmail) lines.push(`  Email: ${identityEmail}`);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    lines.push('', 'Contact details:');
    for (const [field, value] of contact) {
      lines.push(`  ${field}: ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`);
    }
  }
  if (report.summary) lines.push('', 'Summary from the bot:', report.summary);
  const transcript = report.transcript ?? [];
  if (transcript.length > 0) {
    lines.push('', 'Conversation:');
    if (skipped > 0) lines.push(CUT_NOTE);
    for (const message of transcript.slice(skipped)) {
      lines.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', message.text);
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
