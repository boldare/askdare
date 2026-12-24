import { slackLiveChannel } from '@boldare/askdare-slack';

/**
 * Live chat in a Slack thread (ADR-0044, docs/handoff.md): each "Talk to a person" opens a thread in
 * SLACK_HANDOFF_CHANNEL, the team answers the visitor from it with their names and Slack pictures,
 * and a ✅ on any message of the thread ends the chat. On only with all three variables
 * (site/README.md, "Live chat in Slack"); without them the demo keeps its webhook or log
 * (demo-hooks.ts).
 */
const token = process.env.SLACK_BOT_TOKEN;
const signingSecret = process.env.SLACK_SIGNING_SECRET;
const channel = process.env.SLACK_HANDOFF_CHANNEL;

export const teamSlack =
  token && signingSecret && channel
    ? slackLiveChannel({ token, signingSecret, channel, names: true, avatars: true })
    : undefined;
