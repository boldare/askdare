import type { ChatHandoffReport } from '@boldare/askdare/next';
import { escapeMarkdown } from './markdown';

/** Zendesk cuts longer comment bodies at 64 kB without an error, so the note stays under it. */
export const MAX_BODY_BYTES = 60_000;
const MAX_NAME_LENGTH = 255;
/** After an empty line, or Markdown would read it as part of a quote that was cut. */
const CUT_NOTE = "\n\n(Cut to fit Zendesk's size limit.)\n";

const REASONS: Readonly<Record<ChatHandoffReport['reason'], string>> = {
  visitor_asked: 'the visitor asked for a person',
  cannot_help: 'the bot could not help',
  complaint: 'a complaint',
  sensitive: 'a sensitive topic',
  sales: 'a sales question',
};
/** The same plain-address check as core's `emailHandoff`. */
const EMAIL = /^[^\s\u0085<>",;:@()[\]\\]+@[^\s\u0085<>",;:@()[\]\\]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface TicketSettings {
  readonly tags: readonly string[];
  readonly groupId?: number | undefined;
}

interface Requester {
  readonly name: string;
  readonly email: string;
}

type Escape = (value: string) => string;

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
const quoted = (value: string, text: Escape, indent = ''): string[] =>
  value.split(LINE_BREAK).map((line) => `${indent}>${line === '' ? '' : ` ${text(line)}`}`);

/** Adds a field on one line, or its lines quoted under its name, set off from the next field. */
function addField(lines: string[], name: string, value: string, text: Escape): void {
  if (lines.at(-1)?.startsWith('  >')) lines.push('');
  if (LINE_BREAK.test(value)) lines.push(`  ${name}:`, ...quoted(value, text, '  '));
  else lines.push(`  ${name}: ${text(value)}`);
}

/** The contact's heading. A signed-in user's own address comes from your app, not a form. */
const contactHeading = ({ contact, identity }: ChatHandoffReport): string =>
  Object.keys(contact ?? {}).join() === 'email' && contact?.['email'] === identity?.email
    ? 'Contact details:'
    : 'Contact details (typed by the visitor, not verified):';

/** The address the visitor gave, from the form or the signed-in user, valid or not. */
function givenEmail(report: ChatHandoffReport): string | undefined {
  const candidate = report.contact?.['email'] ?? report.identity?.email;
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate : undefined;
}

function requesterEmail(report: ChatHandoffReport): string | undefined {
  const candidate = givenEmail(report);
  return candidate !== undefined && EMAIL.test(candidate) ? candidate : undefined;
}

/** The note's last line: how the team reaches the visitor, or why it can't. */
function replyLine(report: ChatHandoffReport, email: string | undefined): string {
  if (email) return `Reply publicly on this ticket to answer the visitor at ${email}.`;
  return givenEmail(report) === undefined
    ? "The visitor left no email address, so the requester is the OAuth client's agent."
    : "The visitor's email address isn't one Zendesk can take as a requester, so the requester is the OAuth client's agent.";
}

function requester(report: ChatHandoffReport): Requester | undefined {
  const email = requesterEmail(report);
  if (email === undefined) return undefined;
  const contactName = report.contact?.['name'];
  const candidates = [
    typeof contactName === 'string' ? contactName : undefined,
    report.identity?.name,
    email.slice(0, email.indexOf('@')),
  ];
  const name = candidates.map((value) => oneLine(value ?? '')).find((value) => value !== '') ?? '';
  return { name: Array.from(name).slice(0, MAX_NAME_LENGTH).join(''), email };
}

function body(report: ChatHandoffReport, email: string | undefined, dropped: number): string {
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
  // Live tests (ADR-0044, as built in 0.9-h5): with a requester, Zendesk shows the note as plain
  // text, where escapes would show as backslashes. Without one, the ticket is the OAuth client's
  // agent's and Zendesk renders the note as Markdown, so everything the visitor, the model or the
  // signed-in user supplied is escaped there. The bot ID, the language, the field names and the
  // server's IDs match fixed patterns and stay as they are.
  const text: Escape = email === undefined ? escapeMarkdown : (value) => value;
  if (report.identity) {
    const { id, name, email: identityEmail } = report.identity;
    lines.push('', 'Signed-in user:');
    addField(lines, 'ID', id, text);
    if (name) addField(lines, 'Name', name, text);
    if (identityEmail) addField(lines, 'Email', identityEmail, text);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    lines.push('', contactHeading(report));
    for (const [name, value] of contact) {
      const given = typeof value === 'boolean' ? (value ? 'yes' : 'no') : value;
      addField(lines, name, given, text);
    }
  }
  if (report.summary) lines.push('', 'Summary from the bot:', ...quoted(report.summary, text));
  const transcript = report.transcript ?? [];
  if (transcript.length > 0) {
    lines.push('', 'Conversation:');
    if (dropped > 0) {
      lines.push(
        '',
        `(${dropped} earlier ${dropped === 1 ? 'message' : 'messages'} left out to fit Zendesk's size limit.)`,
      );
    }
    for (const message of transcript.slice(dropped)) {
      lines.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', ...quoted(message.text, text));
    }
  }
  lines.push('', replyLine(report, email));
  return `${lines.join('\n')}\n`;
}

const byteLength = (text: string): number => encoder.encode(text).length;

/** Cuts the text to at most `max` bytes of UTF-8, never inside a character. */
function cut(text: string, max: number): string {
  const bytes = encoder.encode(text);
  let end = max;
  // A continuation byte (10xxxxxx) at `end` means a character would be split: start it over.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return decoder.decode(bytes.subarray(0, end));
}

/**
 * The note's text within `MAX_BODY_BYTES`: the oldest messages are left out first, and the text
 * itself is cut only when that isn't enough.
 */
function boundedBody(report: ChatHandoffReport, email: string | undefined): string {
  const messages = report.transcript?.length ?? 0;
  for (let dropped = 0; dropped <= messages; dropped++) {
    const text = body(report, email, dropped);
    if (byteLength(text) <= MAX_BODY_BYTES) return text;
  }
  return `${cut(body(report, email, messages), MAX_BODY_BYTES - byteLength(CUT_NOTE))}${CUT_NOTE}`;
}

/**
 * The JSON of `POST /api/v2/tickets` for one report. It is built once per handoff, so a retry
 * sends the same bytes under the same `Idempotency-Key`.
 */
export function ticketJson(report: ChatHandoffReport, settings: TicketSettings): string {
  const visitor = requester(report);
  return JSON.stringify({
    ticket: {
      subject: oneLine(`Handoff request from ${report.bot}: ${REASONS[report.reason]}`),
      comment: { body: boundedBody(report, visitor?.email), public: false },
      ...(visitor === undefined ? {} : { requester: visitor }),
      external_id: report.id,
      tags: [...new Set([...settings.tags, report.reason])],
      ...(settings.groupId === undefined ? {} : { group_id: settings.groupId }),
    },
  });
}
