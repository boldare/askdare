import { OPENAI_BASE_URL } from './client';
import { checkedBaseURL, knownKeys } from './profiles/factory-options';
import { type ModelProvider, openaiProvider } from './profiles/model-provider';

export interface OpenAIProviderOptions {
  /**
   * Default `process.env.OPENAI_API_KEY`, read on the first request. A key given here is the only
   * setting taken: the organization, project, base URL and custom headers don't come from the
   * environment. Given as `undefined` or empty, the bot answers `bot_unavailable`.
   */
  readonly apiKey?: string | undefined;
  /** Default `https://api.openai.com/v1`, or `OPENAI_BASE_URL` when `apiKey` isn't given. */
  readonly baseURL?: string | undefined;
}

/**
 * Runs bots on OpenAI with a key of their own (ADR-0047):
 *
 * ```ts
 * createChatHandler({
 *   bots,
 *   conversations: postgresConversations(),
 *   provider: openai({ apiKey: process.env.SUPPORT_OPENAI_KEY }),
 * });
 * ```
 *
 * A provider function can return a different one for each bot. Return the same handle while the
 * key is the same, since each handle has its own client.
 *
 * Vector stores, moderation, voice and web search run on that key, moderation and voice unless
 * `services` names another. It needs a conversation store that keeps items, and `files` for
 * attachments. It never follows a redirect. See docs/providers.md.
 */
export function openai(options: OpenAIProviderOptions = {}): ModelProvider {
  knownKeys('openai', options, ['apiKey', 'baseURL'], '');
  return openaiProvider({
    apiKey: options.apiKey,
    keyGiven: Object.hasOwn(options, 'apiKey'),
    baseURL:
      options.baseURL === undefined
        ? undefined
        : checkedBaseURL('openai', options.baseURL, OPENAI_BASE_URL),
  });
}
