import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { guardedInstructions } from '../openai/guardrails';
import { responseTools } from '../openai/tools';
import { defineTool, type LoadedTool, type Tool, type ToolCheck } from './define-tool';
import {
  configuredBot,
  loadedParameters,
  loadTurnTools,
  MAX_TOOL_CHECKS,
  toolChecks,
} from './load';
import { UNTRUSTED, wrapToolOutput } from './outputs';

const plain = defineTool({
  name: 'plain',
  description: 'A tool in code.',
  input: z.object({ word: z.string() }),
  execute: () => 'ok',
});

const loaded = (overrides: Partial<LoadedTool> = {}): LoadedTool => ({
  description: 'Listed description.',
  parameters: { type: 'object', properties: { q: { type: 'string' } } },
  strict: false,
  input: z.looseObject({}).refine((value) => typeof value['q'] === 'string'),
  ...overrides,
});

function remote(
  name: string,
  load: Tool['load'],
  extra: Partial<Parameters<typeof defineTool>[0]> = {},
): Tool {
  return defineTool({
    name,
    description: 'Placeholder.',
    input: z.looseObject({}),
    execute: () => 'ok',
    kind: 'mcp',
    load,
    ...extra,
  });
}

const context = () => ({ signal: new AbortController().signal, report: vi.fn() });

describe('loadTurnTools', () => {
  it('returns the same bot when no tool loads, so its converted tools stay cached', async () => {
    const bot = createBot({ id: 'b', model: 'm', instructions: 'x', tools: [plain] });
    expect(await loadTurnTools(bot, context())).toBe(bot);
  });

  it('gives the turn the loaded description, schema and checker, and leaves out a tool that loads none', async () => {
    const load = vi.fn(async () => loaded());
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [plain, remote('crm__find', load), remote('crm__gone', async () => undefined)],
    });
    const turn = await loadTurnTools(bot, context());
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ botId: 'b' }));
    expect(turn.tools.map((tool) => tool.name)).toEqual(['plain', 'crm__find']);
    expect(bot.tools).toHaveLength(3);
    const find = turn.tools[1] as Tool;
    expect(find.description).toBe('Listed description.');
    expect(find.input.safeParse({ q: 'x' }).success).toBe(true);
    expect(find.input.safeParse({ q: 1 }).success).toBe(false);
    expect(loadedParameters(find)).toEqual({
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      strict: false,
    });
    const sent = responseTools(turn);
    expect(sent[1]).toEqual({
      type: 'function',
      name: 'crm__find',
      description: 'Listed description.',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      strict: false,
    });
  });

  it('adds the approval sentence to a loaded tool that needs approval', async () => {
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [remote('crm__write', async () => loaded(), { approval: { summary: () => 'Do it' } })],
    });
    const [tool] = responseTools(await loadTurnTools(bot, context()));
    expect((tool as { description: string }).description).toMatch(/approves each call/);
  });

  it('leaves out a tool whose load fails or returns something unusable, logging its class only', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [
        remote('a', async () => {
          throw new TypeError('https://mcp.example.com/mcp said no');
        }),
        remote('b', async () => loaded({ parameters: { type: 'array' } })),
        remote('c', async () => loaded({ description: ' ' })),
        remote('d', async () => ({ ...loaded(), input: 'not zod' }) as never),
      ],
    });
    const turn = await loadTurnTools(bot, context());
    expect(turn.tools).toEqual([]);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('mcp.example.com');
    errors.mockRestore();
  });

  it('stops waiting when the turn ends', async () => {
    const controller = new AbortController();
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [remote('slow', () => new Promise(() => {}))],
    });
    const loading = loadTurnTools(bot, { signal: controller.signal, report: vi.fn() });
    controller.abort(new Error('deadline'));
    await expect(loading).rejects.toThrow('deadline');
  });

  it('passes the report on for the add-on to use', async () => {
    const report = vi.fn();
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [
        remote('a', async (context) => {
          context.report(new Error('MCP server "crm" could not be listed'));
          return undefined;
        }),
      ],
    });
    await loadTurnTools(bot, { signal: new AbortController().signal, report });
    expect(report).toHaveBeenCalledWith(new Error('MCP server "crm" could not be listed'));
  });
});

describe('a tool that sat the turn out', () => {
  it('keeps the rule for wrapped results, and still counts as an approval tool', async () => {
    const mcp = remote('crm__write', async () => undefined, {
      approval: { summary: () => 'Write' },
    });
    const bot = createBot({ id: 'b', model: 'm', instructions: 'x', tools: [plain, mcp] });
    const turn = await loadTurnTools(bot, context());
    expect(turn.tools.map((tool) => tool.name)).toEqual(['plain']);
    expect(configuredBot(turn)).toBe(bot);
    expect(configuredBot(bot)).toBe(bot);
    expect(guardedInstructions(turn, 'Help.')).toBe(guardedInstructions(bot, 'Help.'));
    expect(guardedInstructions(turn, 'Help.')).toContain(UNTRUSTED);
  });
});

describe('MCP results', () => {
  it('are wrapped as untrusted whatever toolResults says, and the rule joins the instructions', () => {
    const mcp = remote('crm__find', async () => loaded());
    const trusted = createBot({ id: 'b', model: 'm', instructions: 'x', tools: [plain, mcp] });
    expect(wrapToolOutput(trusted, '{"a":1}', mcp)).toBe(`{"${UNTRUSTED}":{"a":1}}`);
    expect(wrapToolOutput(trusted, '{"a":1}', plain)).toBe('{"a":1}');
    expect(guardedInstructions(trusted, 'Help.')).toContain(UNTRUSTED);
    const none = createBot({ id: 'b', model: 'm', instructions: 'x', tools: [plain] });
    expect(guardedInstructions(none, 'Help.')).not.toContain(UNTRUSTED);
  });
});

describe('toolChecks', () => {
  it('runs each diagnose once, however many tools share it', async () => {
    const diagnose = vi.fn(async (): Promise<ToolCheck[]> => [{ status: 'ok', title: 'Fine.' }]);
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [plain, remote('a', undefined, { diagnose }), remote('b', undefined, { diagnose })],
    });
    expect(await toolChecks(bot, AbortSignal.timeout(1_000))).toEqual([
      { status: 'ok', title: 'Fine.' },
    ]);
    expect(diagnose).toHaveBeenCalledTimes(1);
  });

  it('turns a failing diagnose into a failure by class, and keeps the report within its limits', async () => {
    const many = async (): Promise<ToolCheck[]> =>
      Array.from({ length: 20 }, (_, index) => ({
        status: 'ok' as const,
        title: `${index} ${'x'.repeat(600)}`,
        fix: 'y'.repeat(600),
      }));
    const bot = createBot({
      id: 'b',
      model: 'm',
      instructions: 'x',
      tools: [
        remote('a', undefined, {
          diagnose: async () => {
            throw new Error('secret https://mcp.example.com');
          },
        }),
        remote('b', undefined, { diagnose: many }),
      ],
    });
    const checks = await toolChecks(bot, AbortSignal.timeout(1_000));
    expect(checks[0]).toEqual({ status: 'fail', title: 'The checks of tool "a" failed: Error.' });
    expect(checks).toHaveLength(MAX_TOOL_CHECKS);
    expect(checks.at(-1)).toMatchObject({
      status: 'warn',
      title: expect.stringMatching(/more tool checks/),
    });
    // With room for one, the worst one; with none, nothing, so the report stays valid.
    expect(await toolChecks(bot, AbortSignal.timeout(1_000), 1)).toEqual([checks[0]]);
    expect(await toolChecks(bot, AbortSignal.timeout(1_000), 0)).toEqual([]);
    for (const check of checks) {
      expect(check.title.length).toBeLessThanOrEqual(500);
      expect((check.fix ?? '').length).toBeLessThanOrEqual(500);
    }
  });
});
