// In your app: app/api/chat/[...path]/route.ts
import type { ChatLeadReport } from '@boldare/askdare/next';
import { createChatHandler, webhookHandoff } from '@boldare/askdare/next';
import { bots } from './bot';
import { sendLeadToCrm } from './crm';
import { handoffMessage, postToSlack } from './slack';

/**
 * Leads go to the CRM. A message left through the handoff's form while nobody was available
 * (`source.kind: 'handoff'`) goes to Slack instead, so the team sees it when they are back.
 */
const onLead = async (lead: ChatLeadReport): Promise<void> => {
  if (lead.source.kind === 'handoff') {
    await postToSlack(
      handoffMessage({
        id: lead.id,
        bot: lead.bot,
        locale: lead.locale,
        reason: lead.source.reason,
        available: false,
        contact: lead.values,
        identity: lead.identity,
      }),
    );
    return;
  }
  await sendLeadToCrm(lead);
};

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  // Signed requests to the receiver in handoff-receiver.ts, which posts them to Slack.
  onHandoff: webhookHandoff({
    url: process.env.HANDOFF_WEBHOOK_URL ?? '',
    secret: process.env.HANDOFF_WEBHOOK_SECRET ?? '',
  }),
  onLead,
});
