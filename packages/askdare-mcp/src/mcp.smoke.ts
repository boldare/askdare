/**
 * Live check of `mcpTools` against a real, third-party MCP server, and of OpenAI accepting the
 * tools it lists (ADR-0038, "As built in 0.8-t4": neither was checked before 0.8.0). Run on demand:
 *
 *   SMOKE_MCP_URL=https://… SMOKE_MCP_TOOLS=tool_a,tool_b pnpm build && pnpm smoke packages/askdare-mcp
 *
 * The listed tools are allowed with `approval: false`, so name only tools that read. The first test
 * needs no OpenAI key: it lists the server, prints each tool's fingerprint and loads the tools as a
 * turn does. With `OPENAI_API_KEY` and `SMOKE_MODEL` (see docs/live-testing.md), the second runs a
 * turn on the real model with `SMOKE_MCP_QUESTION`, which should make it call one of the tools: it
 * checks that OpenAI accepts the listed schemas (`strict: false` for most real servers) and that
 * the call comes back as an MCP call that worked. `SMOKE_MCP_TOKEN`, when set, goes to the server
 * as a bearer token, never to OpenAI.
 *
 * The DeepWiki checks of a fixed argument run on their own, also on demand:
 *
 *   pnpm build && SMOKE_MCP_DEEPWIKI=1 pnpm smoke packages/askdare-mcp
 *
 * They allow `ask_wiki_question` of `https://mcp.deepwiki.com/mcp` with `repoName` fixed to
 * `boldare/askdare`. Without an OpenAI key, they run `doctor`'s checks, check that the model's
 * schema has no `repoName`, and ask one question, whose answer must come back as text only. With
 * `OPENAI_API_KEY` and `SMOKE_MODEL`, a turn on the real model must ask DeepWiki.
 */
import { describe, expect, it } from 'vitest';
import { createBot } from '../../askdare/src/bot/define-bot';
import { memoryConversations } from '../../askdare/src/conversations/memory';
import type { ToolCallRecord } from '../../askdare/src/gateway';
import { createOpenAIGateway } from '../../askdare/src/openai/gateway';
import { loadTurnTools } from '../../askdare/src/tools/load';
import { mcpTools } from './mcp-tools';

const url = process.env['SMOKE_MCP_URL'];
const names = (process.env['SMOKE_MCP_TOOLS'] ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const token = process.env['SMOKE_MCP_TOKEN'];
const question = process.env['SMOKE_MCP_QUESTION'];
const apiKey = process.env['OPENAI_API_KEY'];
const model = process.env['SMOKE_MODEL'];

const bot = () =>
  createBot({
    id: 'smoke',
    model: model ?? 'unused',
    instructions: 'Answer in two sentences at most. Use the tools when they can answer.',
    limits: { maxOutputTokens: 1_024 },
    tools: mcpTools({
      server: 'smoke',
      url: url ?? '',
      ...(token ? { headers: () => ({ authorization: `Bearer ${token}` }) } : {}),
      allow: names.map((name) => ({ name, approval: false as const })),
    }),
  });

describe.skipIf(!url || names.length === 0)('mcpTools against a real MCP server (live)', () => {
  it('lists the server, prints the fingerprints, and loads the allowed tools', async () => {
    const tools = bot().tools;
    const checks = (await tools[0]?.diagnose?.(AbortSignal.timeout(15_000))) ?? [];
    console.log(
      `[smoke] ${url}:\n${checks.map((check) => `  ${check.status} ${check.title}`).join('\n')}`,
    );
    expect(checks.filter((check) => check.status === 'fail')).toEqual([]);
    const reports: unknown[] = [];
    const loaded = await loadTurnTools(bot(), {
      signal: AbortSignal.timeout(15_000),
      report: (error) => reports.push(error),
    });
    expect(reports).toEqual([]);
    expect(loaded.tools.map((tool) => tool.name).sort()).toEqual(
      names.map((name) => `smoke__${name}`).sort(),
    );
  }, 60_000);

  it.skipIf(!apiKey || !model || !question)(
    'runs a turn on the real model that calls one of the tools',
    async () => {
      const conversations = memoryConversations();
      const gateway = createOpenAIGateway({ apiKey: apiKey ?? '', maxRetries: 1 });
      const turnBot = await loadTurnTools(bot(), {
        signal: AbortSignal.timeout(15_000),
        report: () => {},
      });
      const conversationId = await conversations.create({
        botId: turnBot.id,
        owner: 'visitor:smoke',
      });
      const calls: ToolCallRecord[] = [];
      let answer = '';
      try {
        const result = await gateway.runTurn({
          bot: turnBot,
          conversationId,
          conversations,
          text: question ?? '',
          context: { locale: 'en' },
          safetyIdentifier: 'askdare-smoke',
          visitorId: `v_${'0f'.repeat(16)}`,
          messageId: 'msg_smoke',
          signal: AbortSignal.timeout(120_000),
          emit: (event) => {
            if (event.type === 'text.delta') answer += event.delta;
          },
          onToolCall: (call) => calls.push(call),
        });
        console.log(
          `[smoke] ${calls.map((call) => `${call.name}: ${call.outcome}`).join(', ')}\n${answer}`,
        );
        expect(result.reason).toBe('completed');
        expect(calls).toContainEqual(expect.objectContaining({ kind: 'mcp', outcome: 'ok' }));
      } finally {
        await conversations.delete(conversationId);
      }
    },
    180_000,
  );
});

const deepwiki = process.env['SMOKE_MCP_DEEPWIKI'] === '1';
const DEEPWIKI_QUESTION = 'How does the chat handler check the session token?';

const deepwikiBot = () =>
  createBot({
    id: 'smoke-deepwiki',
    model: model ?? 'unused',
    instructions:
      'Answer in two sentences at most. Ask deepwiki__ask_wiki_question about how askdare works inside.',
    limits: { maxOutputTokens: 1_024 },
    tools: mcpTools({
      server: 'deepwiki',
      url: 'https://mcp.deepwiki.com/mcp',
      allow: [
        {
          name: 'ask_wiki_question',
          approval: false,
          arguments: { repoName: 'boldare/askdare' },
        },
      ],
      timeoutMs: 30_000,
    }),
  });

describe.skipIf(!deepwiki)('mcpTools with a fixed argument, on DeepWiki (live)', () => {
  it('hides the fixed repository from the model and gets each answer once', async () => {
    const tools = deepwikiBot().tools;
    const checks = (await tools[0]?.diagnose?.(AbortSignal.timeout(15_000))) ?? [];
    console.log(
      `[smoke] DeepWiki:\n${checks.map((check) => `  ${check.status} ${check.title}`).join('\n')}`,
    );
    expect(checks.filter((check) => check.status === 'fail')).toEqual([]);
    const loaded = await tools[0]?.load?.({
      botId: 'smoke-deepwiki',
      signal: AbortSignal.timeout(15_000),
      report: () => {},
    });
    const parameters = loaded?.parameters as { properties?: Record<string, unknown> } | undefined;
    expect(Object.keys(parameters?.properties ?? {})).toEqual(['question']);
    const output = (await tools[0]?.execute(
      { question: DEEPWIKI_QUESTION },
      {
        botId: 'smoke-deepwiki',
        visitorId: `v_${'0f'.repeat(16)}`,
        locale: 'en',
        source: 'chat',
        signal: AbortSignal.timeout(60_000),
      },
    )) as { text?: unknown; structuredContent?: unknown };
    expect(typeof output.text).toBe('string');
    expect(String(output.text).length).toBeGreaterThan(0);
    expect(output.structuredContent).toBeUndefined();
    console.log(
      `[smoke] DeepWiki's answer reached the model as ${String(output.text).length} characters of text`,
    );
  }, 90_000);

  it.skipIf(!apiKey || !model)(
    'runs a turn on the real model that asks DeepWiki',
    async () => {
      const conversations = memoryConversations();
      const gateway = createOpenAIGateway({ apiKey: apiKey ?? '', maxRetries: 1 });
      const turnBot = await loadTurnTools(deepwikiBot(), {
        signal: AbortSignal.timeout(15_000),
        report: () => {},
      });
      const conversationId = await conversations.create({
        botId: turnBot.id,
        owner: 'visitor:smoke',
      });
      const calls: ToolCallRecord[] = [];
      let answer = '';
      try {
        const result = await gateway.runTurn({
          bot: turnBot,
          conversationId,
          conversations,
          text: DEEPWIKI_QUESTION,
          context: { locale: 'en' },
          safetyIdentifier: 'askdare-smoke',
          visitorId: `v_${'0f'.repeat(16)}`,
          messageId: 'msg_smoke_deepwiki',
          signal: AbortSignal.timeout(120_000),
          emit: (event) => {
            if (event.type === 'text.delta') answer += event.delta;
          },
          onToolCall: (call) => calls.push(call),
        });
        console.log(
          `[smoke] ${calls.map((call) => `${call.name}: ${call.outcome}`).join(', ')}\n${answer}`,
        );
        expect(result.reason).toBe('completed');
        expect(calls).toContainEqual(expect.objectContaining({ kind: 'mcp', outcome: 'ok' }));
      } finally {
        await conversations.delete(conversationId);
      }
    },
    180_000,
  );
});
