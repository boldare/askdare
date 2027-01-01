import type { Bot } from '../bot/define-bot';

/**
 * What model call `call` (1-based) of a turn can write, for its reservation: the bot's own limit,
 * else the provider's default, and `limits.maxOutputTokens` on the forced last step. It mirrors what
 * an adapter's port sends (`model/adapter-port.ts`). Without a provider default, every call sends
 * `limits.maxOutputTokens`.
 */
export function callOutputTokens(
  bot: Bot,
  providerDefault: number | undefined,
  call: number,
): number {
  const { limits } = bot;
  if (bot.ownOutputLimit || call >= limits.maxSteps || providerDefault === undefined) {
    return limits.maxOutputTokens;
  }
  return providerDefault;
}
