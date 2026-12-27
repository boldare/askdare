import { type ModelProvider, modelProvider } from '@boldare/askdare';
import { anthropicAdapter } from './adapter';
import { type AnthropicOptions, checkedOptions } from './options';

/**
 * Runs bots on Claude, straight from Anthropic's Messages API (ADR-0047):
 *
 * ```ts
 * createChatHandler({
 *   bots,
 *   conversations: postgresConversations(),
 *   provider: anthropic(), // ANTHROPIC_API_KEY, read on the first request
 * });
 * ```
 *
 * A provider function can return it for some bots only, or one per key. Return the same handle
 * while the key is the same, since each handle has its own client. It needs a conversation store
 * of your own. A bot that uses what Claude doesn't have here is refused at startup, or with a
 * provider function when the bot first gets it. A missing store and attachments without `files`
 * are refused at startup either way. Throws a `TypeError` for a bad option, without printing the
 * key.
 */
export function anthropic(options?: AnthropicOptions): ModelProvider {
  return modelProvider(anthropicAdapter(checkedOptions(options)));
}
