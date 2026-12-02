import type { ChatHandoffReport } from '@boldare/askdare/next';

/*
 * A handoff request as a Slack message, posted to an incoming webhook: the recipe "Handoff to
 * Slack, leads to a CRM" (docs/recipe-slack-crm.md). The webhook's URL holds a secret, and Slack
 * revokes leaked ones: keep it in an environment variable, never in the repository.
 */

const REASONS: Record<ChatHandoffReport['reason'], string> = {
  visitor_asked: 'The visitor asked for a person',
  cannot_help: "The bot couldn't help",
  complaint: 'A complaint',
  sensitive: 'A sensitive topic',
  sales: 'A sales question',
};

type Block =
  | { type: 'header'; text: { type: 'plain_text'; text: string } }
  | {
      type: 'section';
      text?: { type: 'plain_text' | 'mrkdwn'; text: string };
      fields?: { type: 'plain_text' | 'mrkdwn'; text: string }[];
    }
  | { type: 'context'; elements: { type: 'mrkdwn'; text: string }[] };

export interface SlackMessage {
  /** The notification's text, and what clients without blocks show. Required by the webhook. */
  readonly text: string;
  readonly blocks: readonly Block[];
}

/**
 * What the visitor typed goes in `plain_text`, which Slack never formats or parses for mentions:
 * a "<!channel>" or a link in a message stays text. Only our own labels use mrkdwn.
 */
const plain = (text: string) => ({ type: 'plain_text' as const, text: text.slice(0, 2000) || ' ' });

/** The fields of a handoff report the message uses. */
export type HandoffNote = Pick<
  ChatHandoffReport,
  'id' | 'bot' | 'locale' | 'reason' | 'available' | 'contact' | 'summary' | 'identity'
>;

export const handoffMessage = (report: HandoffNote): SlackMessage => {
  const reason = REASONS[report.reason];
  const contact = report.contact ?? {};
  const email = typeof contact['email'] === 'string' ? contact['email'] : '';
  const name = typeof contact['name'] === 'string' ? contact['name'] : '';
  const message = typeof contact['message'] === 'string' ? contact['message'] : '';
  const blocks: Block[] = [
    { type: 'header', text: plain(`${reason} (${report.bot})`) },
    {
      type: 'section',
      fields: [
        plain(`Name: ${name || report.identity?.name || 'not given'}`),
        plain(`Email: ${email || 'not given'}`),
        plain(`Language: ${report.locale}`),
        plain(report.available ? 'Live request' : 'Message left while nobody was available'),
      ],
    },
  ];
  if (message) blocks.push({ type: 'section', text: plain(message) });
  if (report.summary) blocks.push({ type: 'section', text: plain(`Summary: ${report.summary}`) });
  blocks.push({
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: `Handoff \`${report.id}\`, reply by email to the visitor.` },
    ],
  });
  // Nothing the visitor typed in the notification text: only the reason and the bot.
  return { text: `${reason} (${report.bot})`, blocks };
};

/** Posts to the incoming webhook. Slack answers `200` with `ok`; anything else is a failure. */
export const postToSlack = async (message: SlackMessage, signal?: AbortSignal): Promise<void> => {
  const response = await fetch(process.env.SLACK_WEBHOOK_URL ?? '', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
    signal: signal ?? null,
  });
  // The error body is a code such as `invalid_payload` or `channel_not_found`: no message content.
  if (!response.ok) throw new Error(`Slack answered ${response.status}: ${await response.text()}`);
};
