import type { ChatHandoffReport } from '@boldare/askdare/next';
import { escapeForSlack, MAX_SLACK_TEXT, slackText } from './text';

const REASONS: Readonly<Record<ChatHandoffReport['reason'], string>> = {
  visitor_asked: 'the visitor asked for a person',
  cannot_help: 'the bot could not help',
  complaint: 'a complaint',
  sensitive: 'a sensitive topic',
  sales: 'a sales question',
};

/** The thread's first reply in a live chat: what the team does there. */
export const INSTRUCTIONS =
  'Reply in this thread to chat with the visitor. Only text reaches them: files, edits and deletions don’t. React with ✅ to any message here to end the chat. The visitor’s words are the quotes under “Visitor”; anything else this app posts here is from askdare.';

/** The last line of a one-way post: nothing in its thread reaches the visitor. */
function oneWayLine(report: ChatHandoffReport): string {
  const email = report.contact?.['email'] ?? report.identity?.email;
  return typeof email === 'string' && email.trim() !== ''
    ? `Replies here don’t reach the visitor. Write to them at ${email}.`
    : 'Replies here don’t reach the visitor, who left no email address.';
}

function lines(report: ChatHandoffReport, live: boolean, dropped: number): string[] {
  const out = [
    live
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
    `Visitor: ${report.visitor}`,
  ];
  if (report.identity) {
    const { id, name, email } = report.identity;
    out.push('', 'Signed-in user:', `  ID: ${id}`);
    if (name) out.push(`  Name: ${name}`);
    if (email) out.push(`  Email: ${email}`);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    out.push('', 'Contact details:');
    for (const [field, value] of contact) {
      out.push(`  ${field}: ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`);
    }
  }
  if (report.summary) out.push('', 'Summary from the bot:', report.summary);
  const transcript = report.transcript ?? [];
  if (transcript.length > 0) {
    out.push('', 'Conversation:');
    if (dropped > 0) {
      out.push(
        `(${dropped} earlier ${dropped === 1 ? 'message' : 'messages'} left out to fit Slack's limit.)`,
      );
    }
    for (const message of transcript.slice(dropped)) {
      out.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', message.text);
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
  const messages = report.transcript?.length ?? 0;
  for (let dropped = 0; dropped <= messages; dropped++) {
    const text = escapeForSlack(lines(report, live, dropped).join('\n'));
    if (text.length <= MAX_SLACK_TEXT) return text;
  }
  return slackText(lines(report, live, messages).join('\n'), MAX_SLACK_TEXT);
}
