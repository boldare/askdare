// In your app: app/api/chat/[...path]/route.ts
import { createChatHandler, webhookHandoff } from '@boldare/askdare/next';
import { bots } from './bot';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  // Your help desk's webhook, signed with Standard Webhooks headers (docs/handoff.md#webhook).
  onHandoff: webhookHandoff({
    url: process.env.HANDOFF_WEBHOOK_URL ?? '',
    secret: process.env.HANDOFF_WEBHOOK_SECRET ?? '',
  }),
});
