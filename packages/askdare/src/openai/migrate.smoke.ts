/**
 * Live smoke test of moving a conversation out of OpenAI's Conversations API (ADR-0051). Never part
 * of `pnpm test`.
 *
 * Run with a key from a dedicated OpenAI project that has a hard spend limit:
 *   OPENAI_API_KEY=… SMOKE_MODEL=<cheap current model> pnpm smoke migrate
 * With SMOKE_VECTOR_STORE_ID, a file search turn before the move checks that its stored search can
 * be replayed with `store: false`, an open point of the ADR.
 */
import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { importOnReturn } from '../conversations/import-on-return';
import { memoryConversations } from '../conversations/memory';
import type { ProtocolEvent } from '../protocol/events';
import { openaiConversations } from './conversations';
import { createOpenAIGateway } from './gateway';

const apiKey = process.env['OPENAI_API_KEY'];
const model = process.env['SMOKE_MODEL'];
const vectorStoreId = process.env['SMOKE_VECTOR_STORE_ID'];

describe.skipIf(!apiKey || !model)('moving a conversation from OpenAI (live)', () => {
  it('imports a conversation on return, goes on statelessly, then deletes the original', async () => {
    const gateway = createOpenAIGateway({ apiKey: apiKey ?? '', maxRetries: 1 });
    const from = openaiConversations({ apiKey: apiKey ?? '' });
    const to = memoryConversations();
    const moved = importOnReturn({ from, to });
    const bot = createBot({
      id: 'smoke',
      model: model ?? '',
      instructions: 'Answer in one short sentence.',
      limits: { maxOutputTokens: 512 },
      ...(vectorStoreId ? { knowledge: { vectorStoreId, maxResults: 3 } } : {}),
    });
    const ask = async (conversations: typeof from, conversationId: string, text: string) => {
      const events: ProtocolEvent[] = [];
      const result = await gateway.runTurn({
        bot,
        conversationId,
        conversations,
        text,
        context: { locale: 'en' },
        safetyIdentifier: 'askdare-smoke',
        visitorId: `v_${'0f'.repeat(16)}`,
        messageId: 'msg_smoke',
        signal: AbortSignal.timeout(60_000),
        emit: (event) => events.push(event),
      });
      expect(result.reason).toBe('completed');
      return events.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : [])).join('');
    };

    const id = await from.create({ botId: bot.id, owner: 'visitor:smoke' });
    try {
      await ask(from, id, 'My favourite colour is teal. Just say OK.');
      if (vectorStoreId) await ask(from, id, 'Search the documents: what is this site about?');

      // The first read through the wrapper copies the conversation under its own ID.
      const answer = await ask(moved, id, 'What is my favourite colour? One word.');
      expect(await to.info(id)).toMatchObject({ id, botId: 'smoke', owner: 'visitor:smoke' });
      expect(answer.toLowerCase()).toContain('teal');

      // Deleting through the wrapper deletes the original too. Its messages stay readable at
      // OpenAI by their IDs: docs/privacy.md, "What deleting does at OpenAI".
      await moved.delete(id);
      expect(await from.info(id)).toBeUndefined();
      expect(await to.info(id)).toBeUndefined();
    } finally {
      await from.delete(id).catch(() => undefined);
    }
  }, 180_000);
});
