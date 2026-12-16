import type { ChatHandoffReport } from '@boldare/askdare/next';

/** Zendesk cuts longer comment bodies at 64 kB without an error, so the note stays under it. */
export const MAX_BODY_BYTES = 60_000;
const MAX_NAME_LENGTH = 255;
const CUT_NOTE = "\n(Cut to fit Zendesk's size limit.)\n";

const REASONS: Readonly<Record<ChatHandoffReport['reason'], string>> = {
  visitor_asked: 'the visitor asked for a person',
  cannot_help: 'the bot could not help',
  complaint: 'a complaint',
  sensitive: 'a sensitive topic',
  sales: 'a sales question',
};
/** The same plain-address check as core's `emailHandoff`. */
const EMAIL = /^[^\s<>",;:@()[\]\\]+@[^\s<>",;:@()[\]\\]+$/;
const LINE_BREAKS = /[\r\n\p{Zl}\p{Zp}]+/gu;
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

const oneLine = (value: string): string => value.replace(LINE_BREAKS, ' ').trim();

function requesterEmail(report: ChatHandoffReport): string | undefined {
  const candidate = report.contact?.['email'] ?? report.identity?.email;
  return typeof candidate === 'string' && EMAIL.test(candidate) ? candidate : undefined;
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
  // Everything goes as typed, with no Markdown escaping. In a live test Zendesk showed a note with a
  // requester as plain text, where escapes only added backslashes (ADR-0044, as built in 0.9-h5).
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
    if (dropped > 0) {
      lines.push(
        '',
        `(${dropped} earlier ${dropped === 1 ? 'message' : 'messages'} left out to fit Zendesk's size limit.)`,
      );
    }
    for (const message of transcript.slice(dropped)) {
      lines.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', message.text);
    }
  }
  lines.push(
    '',
    email
      ? `Reply publicly on this ticket to answer the visitor at ${email}.`
      : "The visitor left no email address, so the requester is the OAuth client's agent.",
  );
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
