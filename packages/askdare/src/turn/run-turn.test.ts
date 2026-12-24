import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { TokenUsage, TurnRequest } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import type { FunctionCall, PortCall, PortStep, TurnPort } from './port';
import { runTurn } from './run-turn';
import { LAST_STEP_REFUSED, LAST_STEP_RULE } from './step-offer';

/**
 * Core's turn loop against a provider written here (ADR-0047, decision 1): what the loop decides
 * on its own, whichever provider answers.
 */

const USAGE: TokenUsage = {
  inputTokens: 120,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 30,
  reasoningTokens: 0,
};

/** A step of the fake provider: an answer in text, function calls, or both. */
interface FakeStep extends PortStep {
  readonly text: string | undefined;
}

const STEP: Omit<FakeStep, 'text' | 'functionCalls' | 'answerItemId' | 'textItemId'> = {
  reason: 'completed',
  model: 'fake-model-2026',
  usage: USAGE,
  usageKnown: true,
  costUsd: undefined,
  lostAttempt: false,
  webSearchCalls: 0,
  searchedFiles: false,
  citedFiles: false,
};

const answer = (text: string): FakeStep => ({
  ...STEP,
  text,
  functionCalls: [],
  answerItemId: 'msg_fake',
  textItemId: 'msg_fake',
});

const calling = (...calls: FunctionCall[]): FakeStep => ({
  ...STEP,
  text: undefined,
  functionCalls: calls,
  answerItemId: undefined,
  textItemId: undefined,
});

type Script = (call: PortCall) => FakeStep | Promise<FakeStep>;

/**
 * A provider that answers each call with the next step of `script`, the last one again when the
 * script is over. It streams an answer's text as one delta, and stores calls before the text.
 */
function fakePort(
  request: TurnRequest,
  script: readonly Script[],
  overrides: Partial<TurnPort<FakeStep>> = {},
): { readonly port: TurnPort<FakeStep>; readonly calls: PortCall[] } {
  const calls: PortCall[] = [];
  const port: TurnPort<FakeStep> = {
    model: { provider: 'fake', family: 'fake-model' },
    replies: 'after',
    inlineFiles: true,
    accept: () => {},
    async step(call) {
      calls.push(call);
      const next = script[calls.length - 1] ?? script.at(-1);
      if (!next) throw new Error('No step scripted.');
      const step = await next(call);
      if (step.text) {
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: step.text });
      }
      return step;
    },
    stored(step) {
      const ids = new Map<string, string>();
      const items: StoredItem[] = step.functionCalls.map((call) => ({
        id: newItemId(),
        type: 'call',
        callId: call.callId,
        name: call.name,
        arguments: call.arguments,
      }));
      if (step.text !== undefined) {
        const id = newItemId();
        items.push({
          id,
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: step.text }],
        });
        if (step.answerItemId) ids.set(step.answerItemId, id);
      }
      return { items, ids };
    },
    recover: async () => undefined,
    blocked: () => false,
    failure: (error) => (error instanceof Error ? error : new Error('The turn failed.')),
    ...overrides,
  };
  return { port, calls };
}

async function setup(
  definition: Partial<BotDefinition> = {},
  overrides: Partial<TurnRequest> = {},
) {
  const store = memoryConversations();
  const conversationId = await store.create({ botId: 'support', owner: 'visitor:test' });
  const events: ProtocolEvent[] = [];
  const request: TurnRequest = {
    bot: createBot({
      id: 'support',
      model: 'fake-model',
      instructions: 'Be brief.',
      ...definition,
    }),
    conversationId,
    conversations: store,
    text: 'Hi',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...overrides,
  };
  const stored = async (): Promise<readonly StoredItem[]> =>
    (await store.page(conversationId)).items;
  return { store, request, events, stored };
}

/** Each stored item as its type, with a message's role and text. */
const shapes = (items: readonly StoredItem[]): string[] =>
  items.map((item) =>
    item.type === 'message'
      ? `${item.role}: ${item.parts.map((part) => ('text' in part ? part.text : '')).join('')}`
      : item.type,
  );

const weatherTool = (execute: (input: { city: string }) => unknown) =>
  defineTool({
    name: 'get_weather',
    description: 'Current weather for a city.',
    input: z.object({ city: z.string() }),
    execute,
  });

const outputOf = (call: PortCall | undefined, callId: string): string | undefined => {
  const item = call?.items.find((each) => each.type === 'call_output' && each.callId === callId);
  return item?.type === 'call_output' ? item.output : undefined;
};

describe('runTurn', () => {
  it('streams a text answer, reports the step once, and stores the message with the answer', async () => {
    const onStep = vi.fn();
    const { request, events, stored } = await setup({}, { onStep });
    const { port } = fakePort(request, [() => answer('Hello!')]);

    const result = await runTurn(port, request);

    expect(events).toContainEqual({ type: 'text.delta', messageId: 'msg_r', delta: 'Hello!' });
    expect(result).toMatchObject({ reason: 'completed', usage: USAGE });
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(onStep).toHaveBeenCalledWith({ model: 'fake-model-2026', usage: USAGE });
    const items = await stored();
    expect(shapes(items)).toEqual(['user: Hi', 'assistant: Hello!']);
    // Visitors rate the answer by its stored ID.
    expect(result.answerItemId).toBe(items[1]?.id);
  });

  it('checks the arguments, runs the tool once, and stores the call with its output in one append', async () => {
    const execute = vi.fn(({ city }: { city: string }) => ({ city, tempC: 12 }));
    const { request, store, stored } = await setup({ tools: [weatherTool(execute)] });
    const append = vi.spyOn(store, 'append');
    const { port, calls } = fakePort(request, [
      () => calling({ callId: 'call_1', name: 'get_weather', arguments: '{"city":"Oslo"}' }),
      () => answer('It is 12°C in Oslo.'),
    ]);

    const result = await runTurn(port, request);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toEqual({ city: 'Oslo' });
    expect(outputOf(calls[1], 'call_1')).toContain('"tempC":12');
    expect(append.mock.calls.map(([, items]) => items.map((item) => item.type))).toEqual([
      ['message'],
      ['call', 'call_output'],
      ['message'],
    ]);
    expect(shapes(await stored())).toEqual([
      'user: Hi',
      'call',
      'call_output',
      'assistant: It is 12°C in Oslo.',
    ]);
    expect(result.reason).toBe('completed');
  });

  it('never runs a tool whose arguments fail its schema, and sends the error to the next call', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request } = await setup({ tools: [weatherTool(execute)] });
    const { port, calls } = fakePort(request, [
      () => calling({ callId: 'call_1', name: 'get_weather', arguments: '{"city":42}' }),
      () => answer('Which city?'),
    ]);

    await runTurn(port, request);

    expect(execute).not.toHaveBeenCalled();
    expect(outputOf(calls[1], 'call_1')).toContain('Invalid arguments');
  });

  it('holds a call that needs approval, and shows its card once the step is stored', async () => {
    const execute = vi.fn(() => ({ booked: true }));
    const book = defineTool({
      name: 'book_call',
      description: 'Books a call.',
      input: z.object({ day: z.string() }),
      approval: { summary: ({ day }) => `Book a call on ${day}` },
      execute,
    });
    const order: string[] = [];
    const { request, store, stored } = await setup(
      { tools: [book] },
      {
        requestApproval: async () => 'handle_1',
        emit: (event) => order.push(event.type),
      },
    );
    const append = store.append.bind(store);
    vi.spyOn(store, 'append').mockImplementation(async (...args) => {
      const version = await append(...args);
      order.push(`append: ${args[1].map((item) => item.type).join(', ')}`);
      return version;
    });
    const { port, calls } = fakePort(request, [
      () => calling({ callId: 'call_1', name: 'book_call', arguments: '{"day":"Friday"}' }),
    ]);

    const result = await runTurn(port, request);

    expect(execute).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(order).toEqual(['append: message', 'append: call', 'tool.approval']);
    // The call waits for the visitor without an output.
    expect(shapes(await stored())).toEqual(['user: Hi', 'call']);
    expect(result.reason).toBe('completed');
  });

  it('gives the last step at limits.maxSteps its rule, and ends a port that keeps calling with max_steps', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request } = await setup({ tools: [weatherTool(execute)], limits: { maxSteps: 2 } });
    let count = 0;
    const { port, calls } = fakePort(request, [
      () => {
        count += 1;
        return calling({
          callId: `call_${count}`,
          name: 'get_weather',
          arguments: '{"city":"Oslo"}',
        });
      },
    ]);

    const result = await runTurn(port, request);

    expect(calls.map((call) => call.last)).toEqual([false, true]);
    expect(calls.map((call) => call.rule)).toEqual([undefined, LAST_STEP_RULE]);
    expect(result.reason).toBe('max_steps');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('never runs a function the model calls on the last step anyway, and stores why', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, stored } = await setup(
      { tools: [weatherTool(execute)] },
      { reserveCall: async () => false },
    );
    const { port, calls } = fakePort(request, [
      () => calling({ callId: 'call_1', name: 'get_weather', arguments: '{"city":"Oslo"}' }),
    ]);

    const result = await runTurn(port, request);

    expect(execute).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(result.reason).toBe('max_steps');
    const items = await stored();
    expect(shapes(items)).toEqual(['user: Hi', 'call', 'call_output']);
    expect(items[2]).toMatchObject({ callId: 'call_1', output: LAST_STEP_REFUSED });
  });

  it('makes step 1 the last when the budget refuses the call after it', async () => {
    const reserveCall = vi.fn(async () => false);
    const { request } = await setup({ tools: [weatherTool(() => ({}))] }, { reserveCall });
    const { port, calls } = fakePort(request, [() => answer('Only an answer now.')]);

    const result = await runTurn(port, request);

    expect(reserveCall).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ last: true, rule: LAST_STEP_RULE });
    expect(result.reason).toBe('completed');
  });

  it("ends a failed call with the port's failure, and keeps the visitor's message", async () => {
    const { request, stored } = await setup();
    const cause = new Error('The provider is down.');
    const failed = new AskdareError('upstream_error');
    const failure = vi.fn(() => failed);
    const { port } = fakePort(
      request,
      [
        () => {
          throw cause;
        },
      ],
      { failure },
    );

    await expect(runTurn(port, request)).rejects.toBe(failed);

    expect(failure).toHaveBeenCalledWith(cause, false);
    expect(shapes(await stored())).toEqual(['user: Hi']);
  });

  it('notes a message the provider blocked on step 1', async () => {
    const { request, stored } = await setup();
    const { port } = fakePort(
      request,
      [
        () => {
          throw new Error('Blocked by a guardrail.');
        },
      ],
      { blocked: () => true },
    );

    await expect(runTurn(port, request)).rejects.toThrow('Blocked by a guardrail.');

    const items = await stored();
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ type: 'message', role: 'developer' });
    expect(shapes(items)[1]).toContain('[askdare:blocked]');
  });

  it('runs a step again once when the port recovers, without using up a step', async () => {
    const onStep = vi.fn();
    const { request } = await setup({ limits: { maxSteps: 1 } }, { onStep });
    const recover = vi.fn(async () => ({ outputs: [] }));
    const { port, calls } = fakePort(
      request,
      [
        () => {
          throw new Error('A file expired.');
        },
        () => answer('Done.'),
      ],
      { recover },
    );

    const result = await runTurn(port, request);

    expect(recover).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.last)).toEqual([true, true]);
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('completed');
  });

  it('fails as busy when another turn wrote during the step, and stores nothing of the step', async () => {
    const { request, store, stored } = await setup();
    const failure = vi.fn((error: unknown) => error as Error);
    const { port } = fakePort(
      request,
      [
        async () => {
          await store.append(request.conversationId, [visitorItem({ text: 'From another tab' })]);
          return answer('Too late.');
        },
      ],
      { failure },
    );

    await expect(runTurn(port, request)).rejects.toMatchObject({ code: 'rate_limited' });

    expect(failure.mock.calls[0]?.[0]).toMatchObject({ code: 'rate_limited' });
    expect(shapes(await stored())).toEqual(['user: Hi', 'user: From another tab']);
  });
});
