import type OpenAI from 'openai';
import type { ConversationStore } from '../conversations/port';
import { AskdareError } from '../errors';
import { createOpenAIClient, OPENAI_BASE_URL } from './client';
import { createOpenAIConversations } from './conversation-store';
import { checkedBaseURL } from './profiles/factory-options';

export interface OpenAIConversationsOptions {
  /**
   * The key of the OpenAI project the conversations live in. Default `process.env.OPENAI_API_KEY`,
   * read on first use.
   */
  readonly apiKey?: string;
  /**
   * The address of that project, such as another region's while the bot moves (ADR-0051). Must be
   * https, or http on this machine. Default: what the SDK reads from `OPENAI_BASE_URL`, else
   * OpenAI's own address.
   */
  readonly baseURL?: string;
}

/**
 * Conversations stored by OpenAI's Conversations API, askdare's default (ADR-0003). A provider
 * store: the model's items are recorded during each turn, so `context()` returns a reference and
 * askdare appends only what the server writes itself, such as notes of output checks. No database
 * is needed; OpenAI keeps the conversations until they are deleted, and they can't be swept.
 *
 * ```ts
 * createChatHandler({ bots, conversations: openaiConversations() });
 * ```
 */
export function openaiConversations(options: OpenAIConversationsOptions = {}): ConversationStore {
  // Checked when the route loads: the key and every conversation would go to this address.
  const baseURL =
    options.baseURL === undefined
      ? undefined
      : checkedBaseURL('openaiConversations', options.baseURL, OPENAI_BASE_URL);
  let client: OpenAI | undefined;
  return createOpenAIConversations(() => {
    if (!client) {
      const apiKey = options.apiKey ?? process.env['OPENAI_API_KEY'];
      if (!apiKey) {
        throw new AskdareError('bot_unavailable', { cause: 'OPENAI_API_KEY is not configured.' });
      }
      client = createOpenAIClient(baseURL === undefined ? { apiKey } : { apiKey, baseURL });
    }
    return client;
  });
}
