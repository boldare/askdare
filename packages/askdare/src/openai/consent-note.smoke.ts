/**
 * Live smoke test against the real OpenAI API. Never part of `pnpm test`.
 *
 * Checks what ADR-0050 leaves open: the order OpenAI keeps for the note of a visitor's consent sent
 * right before their message in one request. Run with a key from a dedicated OpenAI project that
 * has a hard spend limit:
 *   OPENAI_API_KEY=… SMOKE_MODEL=<cheap current model> pnpm smoke consent-note
 */
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { consentNote, isConsentNote } from '../conversations/consent-notes';
import type { StoredItem } from '../conversations/port';
import { historyReader } from '../conversations/provider-history';
import { openaiConversations } from './conversations';
import { createOpenAIGateway } from './gateway';
import { fromConversationItem } from './items';

const apiKey = process.env['OPENAI_API_KEY'];
const model = process.env['SMOKE_MODEL'];

/** A stored item as `note` for a consent note, a message's role, or its type. */
const shape = (item: StoredItem): string =>
  isConsentNote(item) ? 'note' : item.type === 'message' ? item.role : item.type;

describe.skipIf(!apiKey || !model)('the note of a consent in an OpenAI conversation (live)', () => {
  it('is stored right before the message, and the history shows only the message and the answer', async () => {
    const conversations = openaiConversations(apiKey ? { apiKey } : {});
    const gateway = createOpenAIGateway({ apiKey: apiKey ?? '', maxRetries: 1 });
    const bot = createBot({
      id: 'smoke',
      model: model ?? '',
      instructions: 'Reply with exactly one word: pong.',
      limits: { maxOutputTokens: 64 },
      consent: true,
    });
    const note = consentNote({
      version: 'askdare-1',
      at: Math.floor(Date.now() / 1000),
      locale: 'en',
      text: '0123456789abcdef',
    });
    const conversationId = await conversations.create({ botId: bot.id, owner: 'visitor:smoke' });
    try {
      const result = await gateway.runTurn({
        bot,
        conversationId,
        conversations,
        text: 'ping',
        consentNote: note,
        context: { locale: 'en' },
        safetyIdentifier: 'askdare-smoke',
        visitorId: `v_${'0f'.repeat(16)}`,
        messageId: 'msg_smoke',
        signal: AbortSignal.timeout(60_000),
        emit: () => {},
      });
      expect(result.reason).toBe('completed');

      const listed = await new OpenAI({ apiKey }).conversations.items.list(conversationId, {
        order: 'asc',
        limit: 20,
      });
      const stored = listed.data.map((item) => fromConversationItem(item));
      console.info(`[smoke] consent note: ${stored.map(shape).join(', ')}`);
      expect(stored.map(shape).slice(0, 2)).toEqual(['note', 'user']);

      const page = await historyReader(conversations)?.(conversationId, { consentNotes: true });
      expect(page?.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
      expect(page?.messages[0]?.text).toBe('ping');
      expect(page?.next).toBeUndefined();
    } finally {
      await conversations.delete(conversationId);
    }
  }, 90_000);
});
