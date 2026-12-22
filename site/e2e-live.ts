import { defineBot } from '@boldare/askdare';

/**
 * A bot with live chat after a handoff (ADR-0044), for the end-to-end tests only
 * (e2e/live-chat.spec.ts): its route (app/api/e2e-live) keeps live chats in a memory channel that
 * the tests write to as the person. Off unless ASKDARE_E2E_LIVE is set, which only the Playwright
 * config does: everywhere else its route and page answer 404.
 */
export const E2E_LIVE_BASE_PATH = '/api/e2e-live';

export const e2eLiveEnabled = (): boolean =>
  process.env.ASKDARE_E2E_LIVE === '1' && Boolean(process.env.ASKDARE_MODEL);

export const e2eLiveBot = defineBot({
  id: 'live',
  model: process.env.ASKDARE_MODEL ?? 'mock-model',
  instructions: 'You answer the end-to-end tests.',
  // Only the visitor's button asks for a person, as often as the limits allow: every test asks
  // from one address.
  handoff: {
    model: false,
    live: { names: true, limits: { perMinute: 60 } },
    limits: { perConversation: 10, perVisitorPerDay: 100, perBotPerDay: 10_000 },
  },
  // The tests chat from one address, faster than the per-address defaults allow.
  limits: {
    sessionsPerIpPerHour: 1000,
    conversationsPerIpPerHour: 1000,
    messagesPerIpPerMinute: 1000,
  },
  security: {
    allowedOrigins: (process.env.ASKDARE_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  },
  widget: {
    locale: 'en',
    title: 'Live chat',
    greeting: 'Ask for a person any time.',
    feedback: false,
  },
});
