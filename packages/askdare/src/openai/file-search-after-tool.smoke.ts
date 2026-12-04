/**
 * Live check of 0.8.x-p5: an answer written after another tool's step, in a turn that searched a
 * vector store first. Never part of `pnpm test`. Each run costs one or two file searches ($2.50 per
 * 1,000 calls) plus a few thousand tokens.
 *
 *   OPENAI_API_KEY=… SMOKE_MODEL=<cheap current model> SMOKE_VECTOR_STORE_ID=<a synced store; the
 *   recording used the docs bot's> pnpm smoke file-search-after-tool
 *
 * With `SMOKE_RECORD=1` the turn's two streams are written, redacted, to
 * `testing/fixtures/file-search-then-tool.sse` (the search and the call) and
 * `testing/fixtures/file-search-after-tool.sse` (the answer) for `recorded.test.ts`.
 */
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import { createOpenAIGateway } from './gateway';

const apiKey = process.env['OPENAI_API_KEY'];
const model = process.env['SMOKE_MODEL'];
const vectorStoreId = process.env['SMOKE_VECTOR_STORE_ID'];
const record = process.env['SMOKE_RECORD'] === '1';

/** Leaves out what identifies the project or the caller; the public docs stay. */
function redact(sse: string): string {
  return sse
    .replace(/"safety_identifier":"[^"]*"/g, '"safety_identifier":"redacted"')
    .replace(/"prompt_cache_key":"[^"]*"/g, '"prompt_cache_key":"askdare:smoke"')
    .replace(/"vs_[A-Za-z0-9]+"/g, '"vs_redacted"')
    .replace(/"user":"[^"]*"/g, '"user":null');
}

/** The answers' `output_text` parts, from a stream's terminal event. */
function outputTexts(sse: string): { text: string; annotations: { type: string }[] }[] {
  const terminal = sse
    .split('\n\n')
    .map((block) => block.slice(block.indexOf('data: ') + 'data: '.length))
    .filter((data) => data.includes('"type":"response.completed"'))
    .map((data) => JSON.parse(data) as { response: { output: Record<string, unknown>[] } })
    .at(-1);
  return (terminal?.response.output ?? []).flatMap((item) =>
    item['type'] === 'message'
      ? (item['content'] as { type: string; text: string; annotations: { type: string }[] }[])
      : [],
  );
}

describe.skipIf(!apiKey || !model || !vectorStoreId)('file search, then a tool (live)', () => {
  it('shows sources under an answer written after the tool', async () => {
    const streams: Promise<string>[] = [];
    const gateway = createOpenAIGateway({
      apiKey: apiKey ?? '',
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (String(input).endsWith('/responses')) streams.push(response.clone().text());
        return response;
      },
    });
    const bot = createBot({
      id: 'smoke-docs',
      model: model ?? '',
      instructions: [
        'You answer questions about askdare, a Next.js library for embeddable AI chatbots.',
        // As the docs bot with DeepWiki: one search, then another tool, then the answer. Left to
        // itself, the model sometimes searches again before answering, and that answer is cited.
        'For every question, search the documentation once. After reading the results, call get_release, then answer from what you found without searching again.',
        'Cite the documentation you used.',
      ].join(' '),
      knowledge: { vectorStoreId: vectorStoreId ?? '', maxResults: 3 },
      tools: [
        defineTool({
          name: 'get_release',
          description: "askdare's latest release.",
          input: z.object({}),
          execute: () => ({ version: '0.8.0', released: '2026-12-02' }),
        }),
      ],
      limits: { maxOutputTokens: 1_500, maxSteps: 4 },
    });
    const store = memoryConversations();
    const conversationId = await store.create({ botId: bot.id, owner: 'visitor:smoke' });
    const events: ProtocolEvent[] = [];
    const result = await gateway.runTurn({
      bot,
      conversationId,
      conversations: store,
      text: 'How do I embed the chat on my site, and which release is the latest?',
      context: { locale: 'en' },
      safetyIdentifier: 'f'.repeat(64),
      visitorId: `v_${'ab'.repeat(16)}`,
      messageId: 'msg_smoke',
      signal: AbortSignal.timeout(120_000),
      emit: (event) => events.push(event),
    });
    const bodies = await Promise.all(streams);

    expect(result.reason).toBe('completed');
    const searched = bodies.findIndex((body) => body.includes('"file_search_call"'));
    const answer = bodies.at(-1) ?? '';
    expect(searched).toBeGreaterThanOrEqual(0);
    // What OpenAI sends: the facts the fix rests on, without the text.
    const parts = outputTexts(answer);
    console.info(
      `[smoke] steps: ${bodies.length}; search in step ${searched + 1}; answer step searched: ${answer.includes('"file_search_call"')}; ` +
        `answer annotations: ${parts.flatMap((part) => part.annotations.map((a) => a.type)).join(',') || 'none'}; ` +
        `answer text ends in spaces before punctuation: ${parts.some((part) => / [.,;:]/.test(part.text))}`,
    );
    const citations = events.filter((event) => event.type === 'citation');
    expect(citations.length).toBeGreaterThan(0);

    const { items } = await store.page(conversationId);
    const stored = items.findLast((item) => item.type === 'message' && item.role === 'assistant');
    expect(JSON.stringify(stored)).toContain('"citations"');

    // Recorded only in the case the fix is for: the answer step itself searched nothing.
    if (record && bodies.length === 2 && searched === 0 && !answer.includes('"file_search_call"')) {
      await writeFile(
        new URL('./testing/fixtures/file-search-then-tool.sse', import.meta.url),
        redact(bodies[0] ?? ''),
      );
      await writeFile(
        new URL('./testing/fixtures/file-search-after-tool.sse', import.meta.url),
        redact(answer),
      );
    }
  }, 180_000);
});
