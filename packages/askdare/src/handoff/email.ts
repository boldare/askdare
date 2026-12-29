import type { ChatHandoffReport } from './report';

/** The email `emailHandoff` asks your `send` function to deliver: plain text only. */
export interface HandoffEmail {
  readonly to: string | readonly string[];
  readonly from: string;
  /** The visitor's email, from the handoff form or the signed-in identity, so a reply reaches them. */
  readonly replyTo?: string | undefined;
  /** Fixed text with the bot and the reason; nothing the visitor typed. */
  readonly subject: string;
  readonly text: string;
}

export interface EmailHandoffOptions {
  /** Who gets the requests: your support inbox. */
  readonly to: string | readonly string[];
  /** The sender your mail provider accepts for your domain. */
  readonly from: string;
  /**
   * Sends one email with whatever your app already uses (Resend, Postmark, SES, nodemailer).
   * Throw when it was not sent: askdare then treats the request as not delivered (ADR-0030). As
   * the notice of a live chat in the admin console, the chat still opens while someone takes chats
   * there.
   */
  readonly send: (email: HandoffEmail) => void | Promise<void>;
}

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

/** A plain address with no display name or anything a header could be bent with. */
const EMAIL = /^[^\s\u0085<>",;:@()[\]\\]+@[^\s\u0085<>",;:@()[\]\\]+$/;

/** Every header value goes through this, as a second guard after the fixed texts. */
const header = (value: string): string => oneLine(value);

function checkAddresses(name: string, value: string | readonly string[]): void {
  const list = typeof value === 'string' ? [value] : value;
  if (list.length === 0 || list.some((address) => header(address) !== address || !address)) {
    throw new TypeError(
      `[askdare] emailHandoff: \`${name}\` must be one or more addresses on a single line.`,
    );
  }
}

function replyTo(report: ChatHandoffReport): string | undefined {
  const candidate = report.contact?.['email'] ?? report.identity?.email;
  return typeof candidate === 'string' && EMAIL.test(candidate) ? candidate : undefined;
}

/** The first lines: what happened, and for a live chat where to answer it. */
function opening(report: ChatHandoffReport): string[] {
  if (report.missedId !== undefined) {
    return ['A visitor left a message after a live chat nobody joined.'];
  }
  if (report.live) {
    const url = report.live.url;
    return [
      'A visitor is waiting in a live chat now.',
      ...(url ? [`Answer in the admin console: ${oneLine(url)}`] : []),
    ];
  }
  return [
    report.available
      ? 'A visitor asked to talk to a person.'
      : 'A visitor left a message while nobody was available.',
  ];
}

function body(report: ChatHandoffReport): string {
  const lines = [
    ...opening(report),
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
    `Conversation ID: ${report.conversationId}`,
    `Visitor: ${report.visitor}`,
  ];
  if (report.identity) {
    const { id, name, email } = report.identity;
    lines.push('', 'Signed-in user:');
    addField(lines, 'ID', id);
    if (name) addField(lines, 'Name', name);
    if (email) addField(lines, 'Email', email);
  }
  const contact = Object.entries(report.contact ?? {});
  if (contact.length > 0) {
    lines.push('', contactHeading(report));
    for (const [name, value] of contact) {
      addField(lines, name, typeof value === 'boolean' ? (value ? 'yes' : 'no') : value);
    }
  }
  if (report.summary) lines.push('', 'Summary from the bot:', ...quoted(report.summary));
  if (report.transcript && report.transcript.length > 0) {
    lines.push('', 'Conversation:');
    for (const message of report.transcript) {
      lines.push('', message.role === 'user' ? 'Visitor:' : 'Bot:', ...quoted(message.text));
    }
  }
  const reply = replyTo(report);
  lines.push(
    '',
    reply
      ? `Reply to this email to answer the visitor at ${reply}.`
      : 'The visitor left no email address.',
  );
  return `${lines.join('\n')}\n`;
}

/**
 * A handoff transport that formats the report as a plain-text email and passes it to your
 * `send` function. The visitor's email becomes `replyTo`, so the person answers them directly.
 * Throws when `send` throws.
 */
export function emailHandoff(
  options: EmailHandoffOptions,
): (report: ChatHandoffReport) => Promise<void> {
  checkAddresses('to', options.to);
  checkAddresses('from', options.from);
  const { to, from, send } = options;
  return async (report) => {
    const reply = replyTo(report);
    await send({
      to,
      from,
      ...(reply === undefined ? {} : { replyTo: header(reply) }),
      subject: header(`Handoff request from ${report.bot}: ${REASONS[report.reason]}`),
      text: body(report),
    });
  };
}
