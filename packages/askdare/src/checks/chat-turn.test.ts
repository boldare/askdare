import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { fakeConversations } from '../conversations/testing/fake-store';
import type { ModelGateway, TurnRequest, TurnResult } from '../gateway';
import { type StreamTurnOptions, streamTurn } from '../server/stream-turn';
import { collectSources } from './sources';

/*
 * A chat turn keeps passage text only for a check that asks for it (ADR-0052, decision 4): with
 * the collector as `observe`, the gateway reports what it searched and cited. Without it, the
 * turn's request has no observer.
 */

const COMPLETED: TurnResult = {
  reason: 'completed',
  usage: {
    inputTokens: 10,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 5,
    reasoningTokens: 0,
  },
};

/** A gateway whose turn searches one passage, cites it and answers. */
function searchingGateway(requests: TurnRequest[]): ModelGateway {
  const none = async (): Promise<never> => {
    throw new Error('Not in these tests.');
  };
  return {
    uploadFile: none,
    deleteFiles: none,
    transcribe: none,
    diagnose: none,
    runTurn: async (request) => {
      requests.push(request);
      request.observe?.searched({ key: 'passage:p1', path: 'pricing.md', text: 'Pro: 6 €.' });
      request.observe?.searched({ key: 'passage:p2', path: 'terms.md', text: 'Refunds: 14 days.' });
      request.observe?.cited({
        index: 1,
        key: 'passage:p1',
        kind: 'passage',
        path: 'pricing.md',
        text: 'Pro: 6 €.',
      });
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'It is 6 € [1].' });
      return COMPLETED;
    },
  };
}

function options(gateway: ModelGateway, extra: Partial<StreamTurnOptions>): StreamTurnOptions {
  let id = 0;
  return {
    gateway,
    conversations: fakeConversations(),
    owner: 'visitor:visitor-1',
    bot: createBot({ id: 'support', model: 'test-model', instructions: 'Be brief.' }),
    text: 'How much is Pro?',
    context: { locale: 'en' },
    version: 'default',
    visitorId: 'visitor-1',
    signal: new AbortController().signal,
    issueResumeToken: async (conversationId) => `resume:${conversationId}`,
    pseudonym: async (value) => `hmac(${value})`,
    onError: () => {},
    generateId: () => `id_${++id}`,
    ...extra,
  };
}

async function run(turn: StreamTurnOptions): Promise<void> {
  for await (const _ of streamTurn(turn)) {
    // Read to the end, so the turn runs.
  }
}

describe('a chat turn and its sources', () => {
  it('hands the collector to the gateway, which reports what the turn read', async () => {
    const requests: TurnRequest[] = [];
    const collector = collectSources();
    await run(options(searchingGateway(requests), { source: 'chat', observe: collector.observe }));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.observe).toBe(collector.observe);
    expect(collector.sources()).toEqual([
      { text: 'Pro: 6 €.', cited: true, marker: '[1]', path: 'pricing.md' },
      { text: 'Refunds: 14 days.', cited: false, path: 'terms.md' },
    ]);
  });

  it('has no observer without the collector', async () => {
    const requests: TurnRequest[] = [];
    await run(options(searchingGateway(requests), { source: 'chat' }));
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty('observe');
  });
});
