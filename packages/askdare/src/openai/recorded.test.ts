import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import type { ModelGateway, StepRecord } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import { createOpenAIGateway } from './gateway';
import { testConversations } from './testing/conversations';
import { OPENAI_TEST_BASE_URL, textTurnEvents } from './testing/msw';

/**
 * Streams recorded from the live Responses API in spikes S1 (spikes/s1-openai) and S5
 * (spikes/s5-compaction), replayed byte for byte. They catch drift between our mapper and what
 * OpenAI really sends.
 */
const fixture = (name: string, extension = 'sse'): string =>
  readFileSync(new URL(`./testing/fixtures/${name}.${extension}`, import.meta.url), 'utf8');

const server = setupServer();
let gateway: ModelGateway;
const conversations = testConversations();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({
    apiKey: 'sk-test',
    baseURL: OPENAI_TEST_BASE_URL,
    maxRetries: 0,
  });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bot = createBot({ id: 'support', model: 'gpt-6.1-terra', instructions: 'Be brief.' });

/** Where a turn runs: in an OpenAI conversation, or replayed statelessly from an item store. */
type Mode = 'conversation' | 'stateless';
interface Target {
  readonly conversationId: string;
  readonly conversations: ConversationStore;
}

async function target(mode: Mode): Promise<Target> {
  if (mode === 'conversation') {
    return { conversationId: 'conv_recorded', conversations: conversations.store };
  }
  const store = memoryConversations();
  const conversationId = await store.create({ botId: 'support', owner: 'visitor:test' });
  return { conversationId, conversations: store };
}

function request(events: ProtocolEvent[], where: Target) {
  return {
    bot,
    ...where,
    text: 'replayed',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: (event: ProtocolEvent) => events.push(event),
  };
}

const textStream = (text: string): string =>
  textTurnEvents([text])
    .map(
      (event, index) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: index })}\n\n`,
    )
    .join('');

async function replay(
  name: string,
  mode: Mode,
  edit: (sse: string) => string = (sse) => sse,
): Promise<{ events: ProtocolEvent[]; reason: string; steps: StepRecord[] }> {
  const body = edit(fixture(name));
  server.use(
    http.post(
      `${OPENAI_TEST_BASE_URL}/responses`,
      () => new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    ),
  );
  const events: ProtocolEvent[] = [];
  const steps: StepRecord[] = [];
  const result = await gateway.runTurn({
    bot,
    ...(await target(mode)),
    text: 'replayed',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    onStep: (step) => steps.push(step),
  });
  return { events, reason: result.reason, steps };
}

const textOf = (events: readonly ProtocolEvent[]): string =>
  events.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : [])).join('');

/** The recording's events, each as `event:` and `data:` lines. */
const sseBlocks = (sse: string): string[] => sse.split('\n\n').filter((block) => block !== '');
const sseData = (block: string): Record<string, unknown> =>
  JSON.parse(block.slice(block.indexOf('data: ') + 'data: '.length)) as Record<string, unknown>;
const sseBlock = (data: Record<string, unknown>): string =>
  `event: ${String(data['type'])}\ndata: ${JSON.stringify(data)}`;

/** Adds text deltas to a recording right after its first annotation, as a model may write them. */
const withDeltasAfterAnnotation =
  (deltas: readonly string[]) =>
  (sse: string): string => {
    const blocks = sseBlocks(sse);
    const template = blocks.find((block) => block.startsWith('event: response.output_text.delta'));
    const at = blocks.findIndex((block) =>
      block.startsWith('event: response.output_text.annotation.added'),
    );
    if (!template || at === -1) throw new Error('The recording has no text or no annotation.');
    const added = deltas.map((delta) => sseBlock({ ...sseData(template), delta }));
    return `${[...blocks.slice(0, at + 1), ...added, ...blocks.slice(at + 1)].join('\n\n')}\n\n`;
  };

/** Removes the optional usage details from the terminal event, as some Open Responses servers do. */
const withoutUsageDetails = (sse: string): string =>
  `${sseBlocks(sse)
    .map((block) => {
      if (!block.startsWith('event: response.completed')) return block;
      const data = sseData(block) as { response: { usage: Record<string, unknown> } };
      delete data.response.usage['input_tokens_details'];
      delete data.response.usage['output_tokens_details'];
      return sseBlock(data);
    })
    .join('\n\n')}\n\n`;

/** The files the recorded search returned, in result order, one per page. */
const CONSULTED: ProtocolEvent[] = [
  {
    type: 'citation',
    messageId: 'msg_r',
    index: 1,
    title: 'Migrating from @boldare/openai-assistant',
    url: 'http://localhost:3000/docs/migrating-from-openai-assistant',
  },
  {
    type: 'citation',
    messageId: 'msg_r',
    index: 2,
    title: 'Command line',
    url: 'http://localhost:3000/docs/cli',
  },
];

describe.each<Mode>(['conversation', 'stateless'])(
  'recorded Responses API streams (%s)',
  (mode) => {
    it('maps a plain text turn', async () => {
      const { events, reason } = await replay('text-turn', mode);
      expect(textOf(events)).toBe('The sea shimmered beneath the morning sun.');
      expect(reason).toBe('completed');
      expect(events.every((event) => event.type === 'text.delta')).toBe(true);
    });

    it('maps a step that searched the web to its status, cited pages and one billed search', async () => {
      // Recorded live on 2026-12-01 (y1, web-search.smoke.ts with SMOKE_RECORD=1): the step after
      // search_knowledge found nothing, with max_tool_calls 1.
      const { events, reason, steps } = await replay('web-search', mode);
      expect(reason).toBe('completed');
      expect(events.filter((event) => event.type === 'tool.status')).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'web_search' })]),
      );
      const citations = events.filter((event) => event.type === 'citation');
      expect(citations.length).toBeGreaterThan(0);
      for (const citation of citations)
        expect(citation).toMatchObject({ url: expect.stringMatching(/^https:\/\//) });
      expect(steps).toEqual([expect.objectContaining({ model: 'gpt-6-luna', webSearchCalls: 1 })]);
      // The queries never reach the browser.
      expect(JSON.stringify(events)).not.toContain('site:');
    });

    it('maps a turn that compacts the conversation to its answer alone', async () => {
      // Compaction items arrive before and after the message; they stay on the server.
      const { events, reason, steps } = await replay('compaction-turn', mode);
      expect(textOf(events)).toBe('noted');
      expect(reason).toBe('completed');
      expect(events.every((event) => event.type === 'text.delta')).toBe(true);
      // The compaction passes are reported as reasoning tokens.
      expect(steps).toEqual([
        {
          model: 'gpt-6.1-terra',
          usage: {
            inputTokens: 1714,
            cachedInputTokens: 1065,
            cacheWriteTokens: 525,
            outputTokens: 219,
            reasoningTokens: 213,
          },
        },
      ]);
    });

    it('ends a response that only compacted as max_output_tokens, with zero usage', async () => {
      // Spike S5: compaction counts against max_output_tokens and can leave no answer.
      const { events, reason, steps } = await replay('compaction-only', mode);
      expect(events).toEqual([]);
      expect(reason).toBe('max_output_tokens');
      expect(steps.map((step) => step.usage.inputTokens + step.usage.outputTokens)).toEqual([0]);
    });

    it.skipIf(mode === 'stateless')(
      'lists a compacted conversation without its compaction items',
      async () => {
        server.use(
          http.get(
            `${OPENAI_TEST_BASE_URL}/conversations/conv_recorded/items`,
            () =>
              new HttpResponse(fixture('compaction-items', 'json'), {
                headers: { 'Content-Type': 'application/json' },
              }),
          ),
        );
        const messages = await conversations.listMessages('conv_recorded');
        // Compaction keeps every earlier message in the conversation, so history still shows them.
        expect(messages.map((message) => message.role)).toEqual([
          'user',
          'assistant',
          'user',
          'assistant',
          'user',
          'assistant',
        ]);
        expect(messages[0]?.text).toContain('PAPAYA-42');
        expect(messages.at(-1)?.text).toBe('noted');
      },
    );

    it('retries a request whose replayed attachment expired only when it replays', async () => {
      // Recorded live on 2026-11-30: what /v1/responses answers for files that are gone.
      const { responses } = JSON.parse(fixture('missing-files', 'json')) as {
        responses: { status: number; body: { error: { message: string } } };
      };
      const fileId = /Files \[([^,\]]+)/.exec(responses.body.error.message)?.[1] ?? '';
      const where = await target(mode);
      if (mode === 'stateless') {
        await where.conversations.append(where.conversationId, [
          {
            id: 'itm_old',
            type: 'message',
            role: 'user',
            parts: [{ type: 'file', fileId, kind: 'pdf' }],
          },
        ]);
      }
      let calls = 0;
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/responses`, () => {
          calls += 1;
          return calls === 1
            ? HttpResponse.json(responses.body, { status: responses.status })
            : new HttpResponse(fixture('text-turn'), {
                headers: { 'Content-Type': 'text/event-stream' },
              });
        }),
      );
      const events: ProtocolEvent[] = [];
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const turn = gateway.runTurn(request(events, where));
      if (mode === 'stateless') {
        await expect(turn).resolves.toMatchObject({ reason: 'completed' });
        expect(calls).toBe(2);
      } else {
        // An OpenAI conversation keeps its own items, so it can't go on (verified live on
        // 2026-12-01): it answers as a gone conversation, and the chat starts a new one.
        await expect(turn).rejects.toMatchObject({
          code: 'not_found',
          key: 'error.conversationGone',
        });
        expect(calls).toBe(1);
      }
      warn.mockRestore();
    });

    it.runIf(mode === 'conversation')(
      "asks for the file again when one of the turn's own attachments is gone",
      async () => {
        const { responses } = JSON.parse(fixture('missing-files', 'json')) as {
          responses: { status: number; body: { error: { message: string } } };
        };
        const fileId = /Files \[([^,\]]+)/.exec(responses.body.error.message)?.[1] ?? '';
        server.use(
          http.post(`${OPENAI_TEST_BASE_URL}/responses`, () =>
            HttpResponse.json(responses.body, { status: responses.status }),
          ),
        );
        const events: ProtocolEvent[] = [];
        await expect(
          gateway.runTurn({
            ...request(events, await target(mode)),
            attachments: [{ fileId, kind: 'pdf' }],
          }),
        ).rejects.toMatchObject({ code: 'invalid_input', key: 'error.attachmentExpired' });
      },
    );

    it('maps a file_search turn to text plus one file citation', async () => {
      const { events, steps } = await replay('file-search', mode);
      // Every counter OpenAI reports, for onUsage.
      expect(steps).toEqual([
        {
          model: 'gpt-6.1-terra',
          usage: {
            inputTokens: 2049,
            cachedInputTokens: 0,
            cacheWriteTokens: 1480,
            outputTokens: 58,
            reasoningTokens: 30,
          },
        },
      ]);
      expect(textOf(events)).toContain('Pixel');
      expect(events.filter((event) => event.type === 'citation')).toEqual([
        {
          type: 'citation',
          messageId: 'msg_r',
          index: 1,
          title: 'askdare-handbook.md',
          url: undefined,
        },
      ]);
    });

    it("shows the first step's files under an answer written after another tool", async () => {
      // Recorded live (gpt-6-luna, 2026-12-04, file-search-after-tool.smoke.ts): the first
      // response searched the docs and called a function; the answer, in the second, searched
      // nothing and came with `annotations: []` (0.8.x-p5).
      const streams = [fixture('file-search-then-tool'), fixture('file-search-after-tool')];
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/responses`, () => {
          const body = streams.shift();
          if (body === undefined) throw new Error('No response left to serve.');
          return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
        }),
      );
      const docsBot = createBot({
        id: 'support',
        model: 'gpt-6-luna',
        instructions: 'Be brief.',
        knowledge: { vectorStoreId: 'vs_redacted' },
        tools: [
          defineTool({
            name: 'get_release',
            description: "askdare's latest release.",
            input: z.object({}),
            execute: () => ({ version: '0.8.0', released: '2026-12-02' }),
          }),
        ],
      });
      const events: ProtocolEvent[] = [];
      const where = await target(mode);
      await gateway.runTurn({ ...request(events, where), bot: docsBot });

      expect(streams).toEqual([]);
      expect(textOf(events)).toContain('widget.js');
      expect(events.filter((event) => event.type === 'citation')).toEqual(CONSULTED);
      if (mode === 'stateless') {
        const { items } = await where.conversations.page(where.conversationId);
        expect(JSON.stringify(items.at(-1))).toContain('"citations"');
      }
    });

    it('merges a repeated citation marker, also when the repeat arrives in a later delta', async () => {
      // Spike S8: one answer cited the same passage twice in a row, which showed as `[1] [1]`.
      const { events } = await replay(
        'file-search',
        mode,
        withDeltasAfterAnnotation(['[1] [', '1] Pixel visits', ' on Fridays [1]', '[1', '].']),
      );
      expect(textOf(events)).toBe(
        'The office dog is called **Pixel**. [1] Pixel visits on Fridays [1].',
      );
      expect(events.filter((event) => event.type === 'citation')).toHaveLength(1);
    });

    it('counts usage details a server left out as zero', async () => {
      // Spike S6b: the details objects are optional on Open Responses servers.
      const { events, reason, steps } = await replay('text-turn', mode, withoutUsageDetails);
      expect(textOf(events)).toBe('The sea shimmered beneath the morning sun.');
      expect(reason).toBe('completed');
      expect(steps).toEqual([
        {
          model: expect.any(String),
          usage: {
            inputTokens: 21,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 13,
            reasoningTokens: 0,
          },
        },
      ]);
    });

    it('runs a recorded tool call and keeps its arguments on the server', async () => {
      const bodies: Record<string, unknown>[] = [];
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
          bodies.push((await request.json()) as Record<string, unknown>);
          const stream = bodies.length === 1 ? fixture('function-call') : textStream('It is 12°C.');
          return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        }),
      );
      const weatherBot = createBot({
        id: 'support',
        model: 'gpt-6.1-terra',
        instructions: 'Use tools.',
        tools: [
          defineTool({
            name: 'get_weather',
            description: 'Current weather for a city.',
            input: z.object({ city: z.string() }),
            execute: ({ city }) => ({ city, tempC: 12 }),
          }),
        ],
      });
      const events: ProtocolEvent[] = [];
      await gateway.runTurn({ ...request(events, await target(mode)), bot: weatherBot });

      const call = /"call_id":"(call_[A-Za-z0-9]+)"/.exec(fixture('function-call'))?.[1];
      // A conversation gets only what is new; a stateless request the whole turn so far.
      const input = bodies[1]?.['input'] as unknown[];
      expect(input).toHaveLength(mode === 'conversation' ? 1 : 3);
      expect(input.at(-1)).toEqual({
        type: 'function_call_output',
        call_id: call,
        output: JSON.stringify({ city: 'Warsaw', tempC: 12 }),
      });
      if (mode === 'stateless') {
        expect(input.slice(0, 2)).toEqual([
          { role: 'user', content: 'replayed' },
          {
            type: 'function_call',
            call_id: call,
            name: 'get_weather',
            arguments: expect.any(String),
          },
        ]);
      }
      expect(
        events.filter((event) => event.type === 'tool.status').map((event) => event.state),
      ).toEqual(['running', 'done']);
      expect(JSON.stringify(events)).not.toContain('Warsaw');
      expect(textOf(events)).toBe('It is 12°C.');
    });

    it("sends the recorded call's UI payload after its status, and only what ui picked (ADR-0017)", async () => {
      let served = false;
      server.use(
        http.post(`${OPENAI_TEST_BASE_URL}/responses`, () => {
          const first = !served;
          served = true;
          const stream = first ? fixture('function-call') : textStream('It is 12°C.');
          return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        }),
      );
      const weatherBot = createBot({
        id: 'support',
        model: 'gpt-6.1-terra',
        instructions: 'Use tools.',
        tools: [
          defineTool({
            name: 'get_weather',
            description: 'Current weather for a city.',
            input: z.object({ city: z.string() }),
            execute: ({ city }) => ({ city, tempC: 12, station: 'internal-42' }),
            ui: (result) => ({ tempC: result.tempC }),
          }),
        ],
      });
      const events: ProtocolEvent[] = [];
      await gateway.runTurn({ ...request(events, await target(mode)), bot: weatherBot });

      const call = /"call_id":"(call_[A-Za-z0-9]+)"/.exec(fixture('function-call'))?.[1];
      const kinds = events
        .filter((event) => event.type === 'tool.status' || event.type === 'tool.ui')
        .map((event) => (event.type === 'tool.status' ? event.state : event.type));
      expect(kinds).toEqual(['running', 'done', 'tool.ui']);
      expect(events.find((event) => event.type === 'tool.ui')).toEqual({
        type: 'tool.ui',
        messageId: 'msg_r',
        callId: call,
        name: 'get_weather',
        data: { tempC: 12 },
      });
      const ui = events.findIndex((event) => event.type === 'tool.ui');
      expect(events.findIndex((event) => event.type === 'text.delta')).toBeGreaterThan(ui);
      expect(JSON.stringify(events)).not.toContain('internal-42');
    });
  },
);
