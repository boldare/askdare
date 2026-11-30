/**
 * Live check of web search as a fallback (ADR-0038, decision 3). Never part of `pnpm test`. Each
 * run costs one or two searches ($10 per 1,000 calls) plus their content tokens.
 *
 *   OPENAI_API_KEY=… SMOKE_MODEL=<cheap current model> pnpm smoke web-search
 *
 * The bot's own index finds nothing, so the second step may search the web. With
 * `SMOKE_RECORD=1` the stream of the step that searched is written, redacted, to
 * `testing/fixtures/web-search.sse` for the recorded tests.
 */
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { WEB_SEARCH } from '../bot/web-search';
import { memoryConversations } from '../conversations/memory';
import type { StepRecord } from '../gateway';
import type { KnowledgeIndex } from '../knowledge/port';
import type { ProtocolEvent } from '../protocol/events';
import { createOpenAIGateway } from './gateway';

const apiKey = process.env['OPENAI_API_KEY'];
const model = process.env['SMOKE_MODEL'];
const record = process.env['SMOKE_RECORD'] === '1';

/** An own index with nothing in it: every `search_knowledge` returns no passages. */
const EMPTY_INDEX = {
  search: async () => [],
  passage: async () => undefined,
  diagnose: async () => [],
} as unknown as KnowledgeIndex;

/** Leaves out what identifies the project or the caller; the public pages stay. */
function redact(sse: string): string {
  return sse
    .replace(/"safety_identifier":"[^"]*"/g, '"safety_identifier":"redacted"')
    .replace(/"prompt_cache_key":"[^"]*"/g, '"prompt_cache_key":"askdare:smoke"')
    .replace(/"user":"[^"]*"/g, '"user":null');
}

describe.skipIf(!apiKey || !model)('web search (live)', () => {
  it('searches the web only after the index found nothing, and cites the pages', async () => {
    const streams: string[] = [];
    const gateway = createOpenAIGateway({
      apiKey: apiKey ?? '',
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (String(input).endsWith('/responses')) {
          const copy = response.clone();
          streams.push('');
          const at = streams.length - 1;
          void copy.text().then((text) => {
            streams[at] = text;
          });
        }
        return response;
      },
    });
    const bot = createBot({
      id: 'smoke-web',
      model: model ?? '',
      instructions:
        'You answer questions about public transport. Search the documents with search_knowledge before answering.',
      knowledge: { index: EMPTY_INDEX },
      webSearch: { contextSize: 'low', limits: { perTurn: 1 } },
      limits: { maxOutputTokens: 600, maxSteps: 3 },
    });
    const store = memoryConversations();
    const conversationId = await store.create({ botId: bot.id, owner: 'visitor:smoke' });
    const events: ProtocolEvent[] = [];
    const steps: StepRecord[] = [];
    let counted = 0;
    const result = await gateway.runTurn({
      bot,
      conversationId,
      conversations: store,
      text: 'What is the current price of a single ticket on the Paris metro?',
      context: { locale: 'en' },
      safetyIdentifier: 'f'.repeat(64),
      visitorId: `v_${'ab'.repeat(16)}`,
      messageId: 'msg_smoke',
      signal: AbortSignal.timeout(120_000),
      emit: (event) => events.push(event),
      onStep: (step) => steps.push(step),
      webSearch: {
        left: async () => 1 - counted,
        count: async (searches) => {
          counted += searches;
        },
      },
    });

    expect(result.reason).toBe('completed');
    const statuses = events.filter((event) => event.type === 'tool.status');
    expect(statuses.map((event) => event.name)).toContain('search_knowledge');
    expect(statuses.map((event) => event.name)).toContain(WEB_SEARCH);
    expect(counted).toBe(1);
    expect(steps.reduce((sum, step) => sum + (step.webSearchCalls ?? 0), 0)).toBeGreaterThan(0);
    const citations = events.filter((event) => event.type === 'citation');
    expect(citations.length).toBeGreaterThan(0);
    for (const citation of citations) expect(citation.url).toMatch(/^https?:\/\//);

    if (record) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const searched = streams.find((stream) => stream.includes('"web_search_call"'));
      expect(searched).toBeDefined();
      await writeFile(
        new URL('./testing/fixtures/web-search.sse', import.meta.url),
        redact(searched ?? ''),
      );
    }
  }, 180_000);
});
