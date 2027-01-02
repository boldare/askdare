import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { consentNote, isConsentNote } from '../conversations/consent-notes';
import { declinedNote } from '../conversations/declined-notes';
import {
  formSentNote,
  formValuesItem,
  handoffNote,
  storedHandoffNote,
} from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { TokenUsage, TurnRequest } from '../gateway';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex } from '../knowledge/memory-index';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import { handoffOutput, readHandoffOutput } from '../tools/handoff';
import type { FunctionCall, PortCall, PortRecord, PortStep, TurnPort } from './port';
import { runTurn } from './run-turn';
import { HIDDEN_HANDOFF_RULE, LAST_STEP_REFUSED, LAST_STEP_RULE, NOT_OFFERED } from './step-offer';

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

  it.each<[string, Partial<BotDefinition['limits']>, number | undefined, number[][]]>([
    ["the provider's default, and 1,024 for the last step", {}, 4_096, [[4_096], [1_024]]],
    ["the bot's own limit on every call", { maxOutputTokens: 512 }, 4_096, [[512], [512]]],
    [
      "limits.maxOutputTokens on a port without a default (OpenAI's path)",
      {},
      undefined,
      [[1_024], [1_024]],
    ],
  ])('reserves each later call at what it can write: %s', async (_, limits, tokens, expected) => {
    const reserveCall = vi.fn(async (_tokens: number) => true);
    const { request } = await setup(
      { tools: [weatherTool(() => ({ tempC: 12 }))], limits: { ...limits, maxSteps: 3 } },
      { reserveCall },
    );
    let count = 0;
    const asks = (): FakeStep => {
      count += 1;
      return calling({
        callId: `call_${count}`,
        name: 'get_weather',
        arguments: '{"city":"Oslo"}',
      });
    };
    const { port, calls } = fakePort(
      request,
      [asks, asks, () => answer('Done.')],
      tokens === undefined ? {} : { defaultMaxOutputTokens: tokens },
    );

    expect((await runTurn(port, request)).reason).toBe('completed');
    expect(calls).toHaveLength(3);
    expect(reserveCall.mock.calls).toEqual(expected);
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

/** What a provider with its own copy of an answer stores: that copy first, then what it covers. */
function storedWithNative(step: FakeStep): PortRecord {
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
  const copy: StoredItem = {
    id: newItemId(),
    type: 'native',
    provider: 'fake',
    family: 'fake-model',
    covers: items.map((item) => item.id),
    data: { blocks: items.length },
  };
  return { items: [copy, ...items], ids };
}

const declined = (step: FakeStep): FakeStep => ({ ...step, reason: 'content_filter' });

const DECLINED = shapes([declinedNote(false)])[0];
const DECLINED_ACTED = shapes([declinedNote(true)])[0];
const LEAD = 'This app received the following while the visitor was writing.';

const oslo: FunctionCall = { callId: 'call_1', name: 'get_weather', arguments: '{"city":"Oslo"}' };

const bookTool = (execute: () => unknown) =>
  defineTool({
    name: 'book_call',
    description: 'Books a call.',
    input: z.object({ day: z.string() }),
    approval: { summary: ({ day }) => `Book a call on ${day}` },
    execute,
  });

const offerForm = defineForm({
  name: 'offer',
  description: 'Contact details for a sales offer.',
  title: 'Get an offer',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});

describe('runTurn on an append-only port (ADR-0047, decisions 2 to 4)', () => {
  it('appends a native item with the items it covers and the outputs of the calls, in one append', async () => {
    const { request, store } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    const append = vi.spyOn(store, 'append');
    const { port } = fakePort(
      request,
      [
        () => ({ ...calling(oslo), text: 'Let me check.', textItemId: 'msg_c' }),
        () => answer('It is 12°C in Oslo.'),
      ],
      { appendOnly: true, stored: storedWithNative },
    );

    await runTurn(port, request);

    const step = append.mock.calls[1]?.[1] ?? [];
    expect(step.map((item) => item.type)).toEqual(['native', 'call', 'message', 'call_output']);
    const [copy, call, message] = step;
    expect(copy?.type === 'native' ? copy.covers : undefined).toEqual([call?.id, message?.id]);
  });

  it('reads the instructions once per turn, also for a step run again, and sends them on every call', async () => {
    let read = 0;
    const instructions = vi.fn(() => {
      read += 1;
      return `It is ${read} o'clock.`;
    });
    const { request } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))], instructions });
    const recover = vi.fn(async () => ({ outputs: [] }));
    const { port, calls } = fakePort(
      request,
      [
        () => calling(oslo),
        () => {
          throw new Error('A file expired.');
        },
        () => calling({ callId: 'call_2', name: 'get_weather', arguments: '{"city":"Bergen"}' }),
        () => answer('Both are at 12°C.'),
      ],
      { appendOnly: true, recover },
    );

    const result = await runTurn(port, request);

    expect(result.reason).toBe('completed');
    expect(recover).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4);
    expect(instructions).toHaveBeenCalledTimes(1);
    expect(new Set(calls.map((call) => call.instructions))).toEqual(
      new Set([calls[0]?.instructions]),
    );
  });

  it('reads the instructions for every call on a port without the flag', async () => {
    let read = 0;
    const instructions = vi.fn(() => {
      read += 1;
      return `It is ${read} o'clock.`;
    });
    const { request } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))], instructions });
    const { port, calls } = fakePort(request, [() => calling(oslo), () => answer('12°C.')]);

    await runTurn(port, request);

    expect(calls).toHaveLength(2);
    expect(instructions).toHaveBeenCalledTimes(2);
    expect(calls[0]?.instructions).not.toBe(calls[1]?.instructions);
  });

  it('fails with bot_unavailable in a conversation the provider keeps, and appends nothing', async () => {
    const { request, store } = await setup();
    vi.spyOn(store, 'context').mockResolvedValue({
      kind: 'provider',
      provider: 'fake',
      ref: 'conv_fake',
      version: 0,
    });
    const append = vi.spyOn(store, 'append');
    const { port, calls } = fakePort(request, [() => answer('Never sent.')], { appendOnly: true });

    await expect(runTurn(port, request)).rejects.toMatchObject({ code: 'bot_unavailable' });

    expect(append).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("leaves a handoff note appended during a step out of the turn's later calls", async () => {
    const { request, store, stored } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    await store.append(request.conversationId, [
      visitorItem({ text: 'Hello' }),
      {
        id: newItemId(),
        type: 'message',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Hi!' }],
      },
      handoffNote('unavailable'),
    ]);
    const { port, calls } = fakePort(
      request,
      [
        async () => {
          await store.append(request.conversationId, [handoffNote('requested')]);
          return calling(oslo);
        },
        () => answer('It is 12°C in Oslo.'),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    const [first, second] = calls;
    expect(shapes(first?.items ?? [])).toEqual([
      'user: Hello',
      'assistant: Hi!',
      'user: Hi',
      `developer: ${LEAD}\nThe visitor asked for a person, but nobody from the team is available right now.`,
    ]);
    expect(second?.items).toEqual([
      ...(first?.items ?? []),
      expect.objectContaining({ type: 'call', callId: 'call_1' }),
      expect.objectContaining({ type: 'call_output', callId: 'call_1' }),
    ]);
    // The note is stored before the step's items, and waits for the visitor's next message.
    expect(shapes(await stored()).slice(3, 6)).toEqual([
      'user: Hi',
      expect.stringContaining('[askdare:handoff] requested'),
      'call',
    ]);
  });

  it("leaves a form's values appended during a step out of the turn's later calls", async () => {
    const { request, store, stored } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    const { port, calls } = fakePort(
      request,
      [
        async () => {
          await store.append(request.conversationId, [
            formSentNote('contact', 'call_form'),
            formValuesItem([['Topic', 'Pricing']]),
          ]);
          return calling(oslo);
        },
        () => answer('It is 12°C in Oslo.'),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    const [first, second] = calls;
    expect(shapes(first?.items ?? [])).toEqual(['user: Hi']);
    expect(second?.items).toEqual([
      ...(first?.items ?? []),
      expect.objectContaining({ type: 'call', callId: 'call_1' }),
      expect.objectContaining({ type: 'call_output', callId: 'call_1' }),
    ]);
    expect(shapes(await stored()).slice(1, 4)).toEqual([
      expect.stringContaining('[askdare:form] contact sent call_form'),
      'user: [askdare:form-values]\nTopic: Pricing',
      'call',
    ]);
  });

  it('runs none of the calls of a declined step, and stores only the declined note', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const book = vi.fn(() => ({ booked: true }));
    const run = vi.fn(async () => ({ state: 'sent' as const }));
    const showForm = vi.fn(async () => ({ handle: 'form_handle' }));
    const requestApproval = vi.fn(async () => 'approval_handle');
    const { request, events, stored } = await setup(
      { tools: [weatherTool(execute), bookTool(book)] },
      { handoff: { offered: true, run }, showForm, requestApproval },
    );
    const { port } = fakePort(
      request,
      [
        () =>
          declined({
            ...calling(
              oslo,
              { callId: 'call_b', name: 'book_call', arguments: '{"day":"Friday"}' },
              { callId: 'call_h', name: 'handoff', arguments: '{}' },
              { callId: 'call_f', name: 'show_form', arguments: '{"form":"contact"}' },
              { callId: 'call_s', name: 'suggest_replies', arguments: '{"items":["Yes","No"]}' },
            ),
            text: 'Here is how you',
            answerItemId: 'msg_partial',
            textItemId: 'msg_partial',
          }),
      ],
      { appendOnly: true },
    );

    const result = await runTurn(port, request);

    for (const hook of [execute, book, run, showForm, requestApproval]) {
      expect(hook).not.toHaveBeenCalled();
    }
    // No answer to rate and no options, at the version the note left.
    expect(result).toEqual({ reason: 'content_filter', usage: USAGE, version: 2 });
    expect(shapes(await stored())).toEqual(['user: Hi', DECLINED]);
    const acting = ['tool.status', 'tool.approval', 'handoff', 'form', 'replies'];
    expect(events.filter((event) => acting.includes(event.type))).toEqual([]);
  });

  it('says a tool may have acted once an earlier step of the turn ran one', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, stored } = await setup({ tools: [weatherTool(execute)] });
    const { port } = fakePort(request, [() => calling(oslo), () => declined(answer('Partial'))], {
      appendOnly: true,
    });

    const result = await runTurn(port, request);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('content_filter');
    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', DECLINED_ACTED]);
  });

  it('says a tool may have acted after an approved card', async () => {
    const book = vi.fn(() => ({ booked: true }));
    const { request, stored } = await setup(
      { tools: [bookTool(book)] },
      { requestApproval: async () => 'approval_handle' },
    );
    const card: FunctionCall = {
      callId: 'call_b',
      name: 'book_call',
      arguments: '{"day":"Friday"}',
    };
    await runTurn(fakePort(request, [() => calling(card)], { appendOnly: true }).port, request);
    const approved: TurnRequest = { ...request, text: '', approval: { ...card, approve: true } };

    const result = await runTurn(
      fakePort(approved, [() => declined(answer('Partial'))], { appendOnly: true }).port,
      approved,
    );

    expect(book).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('content_filter');
    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', DECLINED_ACTED]);
  });

  it('says nothing acted when the turn ran only calls that act on nothing', async () => {
    const { request, stored } = await setup();
    const { port } = fakePort(
      request,
      [
        () =>
          calling({ callId: 'call_s', name: 'suggest_replies', arguments: '{"items":["Yes"]}' }),
        () => declined(answer('Partial')),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', DECLINED]);
  });

  it('says nothing acted when the turn only showed a form', async () => {
    const showForm = vi.fn(async () => ({ handle: 'form_handle' }));
    const { request, stored } = await setup({ forms: [offerForm] }, { showForm });
    const { port } = fakePort(
      request,
      [
        () => calling({ callId: 'call_f', name: 'show_form', arguments: '{"form":"offer"}' }),
        () => declined(answer('Partial')),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    expect(showForm).toHaveBeenCalledWith('offer', 'call_f');
    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', DECLINED]);
  });

  it('says nothing acted when the turn only searched the knowledge base', async () => {
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    const search = vi.spyOn(index, 'search');
    const { request, stored } = await setup({ knowledge: { index } });
    const { port } = fakePort(
      request,
      [
        () =>
          calling({ callId: 'call_k', name: 'search_knowledge', arguments: '{"query":"pricing"}' }),
        () => declined(answer('Partial')),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    expect(search).toHaveBeenCalledTimes(1);
    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', DECLINED]);
  });

  it('says nothing acted when only an earlier turn ran a tool', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, stored } = await setup({ tools: [weatherTool(execute)] });
    await runTurn(
      fakePort(request, [() => calling(oslo), () => answer('It is 12°C in Oslo.')], {
        appendOnly: true,
      }).port,
      request,
    );
    const next: TurnRequest = { ...request, text: 'And something else?' };

    const result = await runTurn(
      fakePort(next, [() => declined(answer('Partial'))], { appendOnly: true }).port,
      next,
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('content_filter');
    expect(shapes(await stored()).slice(-2)).toEqual(['user: And something else?', DECLINED]);
  });

  it("says a tool may have acted when a form's values came in after it", async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, store, stored } = await setup({ tools: [weatherTool(execute)] });
    const { port } = fakePort(
      request,
      [
        () => calling(oslo),
        async () => {
          await store.append(request.conversationId, [
            formSentNote('contact', 'call_form'),
            formValuesItem([['Topic', 'Pricing']]),
          ]);
          return calling({
            callId: 'call_s',
            name: 'suggest_replies',
            arguments: '{"items":["Yes"]}',
          });
        },
        () => declined(answer('Partial')),
      ],
      { appendOnly: true },
    );

    await runTurn(port, request);

    expect(execute).toHaveBeenCalledTimes(1);
    // The values are no message of the visitor's, so the tool still counts.
    expect(shapes(await stored())).toEqual([
      'user: Hi',
      'call',
      'call_output',
      expect.stringContaining('[askdare:form] contact sent call_form'),
      'user: [askdare:form-values]\nTopic: Pricing',
      'call',
      'call_output',
      DECLINED_ACTED,
    ]);
  });

  it('ends a declined last step with content_filter, without refusing its call', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, stored } = await setup({
      tools: [weatherTool(execute)],
      limits: { maxSteps: 1 },
    });
    const { port, calls } = fakePort(request, [() => declined(calling(oslo))], {
      appendOnly: true,
    });

    const result = await runTurn(port, request);

    expect(calls[0]?.last).toBe(true);
    expect(result.reason).toBe('content_filter');
    expect(execute).not.toHaveBeenCalled();
    const items = await stored();
    expect(items.some((item) => item.type === 'call_output')).toBe(false);
    expect(JSON.stringify(items)).not.toContain(JSON.stringify(LAST_STEP_REFUSED));
    expect(shapes(items)).toEqual(['user: Hi', DECLINED]);
  });

  it('still ends with content_filter when the note fails, and logs the error code only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { request, store, stored } = await setup();
      const { port } = fakePort(
        request,
        [
          async () => {
            await store.append(request.conversationId, [visitorItem({ text: 'From another tab' })]);
            return declined(answer('A partial answer'));
          },
        ],
        { appendOnly: true },
      );

      const result = await runTurn(port, request);

      expect(result.reason).toBe('content_filter');
      expect(error.mock.calls).toEqual([
        ['[askdare] could not note a declined turn, so it stays in the conversation: rate_limited'],
      ]);
      expect(shapes(await stored())).toEqual(['user: Hi', 'user: From another tab']);
    } finally {
      error.mockRestore();
    }
  });

  it('still runs the calls of a content_filter step on a port without the flag', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const { request, stored } = await setup({ tools: [weatherTool(execute)] });
    const { port } = fakePort(request, [() => declined(calling(oslo)), () => answer('12°C.')]);

    const result = await runTurn(port, request);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.reason).toBe('completed');
    expect(shapes(await stored())).toEqual(['user: Hi', 'call', 'call_output', 'assistant: 12°C.']);
  });

  it("sends none of a declined turn's items in the next turn's request", async () => {
    const { request, stored } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    await runTurn(
      fakePort(request, [() => calling(oslo), () => declined(answer('Partial'))], {
        appendOnly: true,
      }).port,
      request,
    );
    const span = (await stored()).slice(0, 3);
    const next: TurnRequest = { ...request, text: 'Something else, then.' };

    const appendOnly = fakePort(next, [() => answer('Sure.')], { appendOnly: true });
    await runTurn(appendOnly.port, next);
    const other: TurnRequest = { ...request, text: 'And now?' };
    const plain = fakePort(other, [() => answer('Yes.')]);
    await runTurn(plain.port, other);

    expect(shapes(appendOnly.calls[0]?.items ?? [])).toEqual([
      'user: Something else, then.',
      `developer: ${LEAD}\nAn earlier message from the visitor, and everything done for it, were left out because you declined to answer it. A tool may already have acted on it, and what it did stands.`,
    ]);
    const sent = [...(appendOnly.calls[0]?.items ?? []), ...(plain.calls[0]?.items ?? [])];
    for (const item of span) expect(sent.map((each) => each.id)).not.toContain(item.id);
    expect(shapes(plain.calls[0]?.items ?? [])).toEqual([
      DECLINED_ACTED,
      'user: Something else, then.',
      'assistant: Sure.',
      'user: And now?',
    ]);
  });
});

describe('runTurn on a port that sends every function (ADR-0047, decision 1)', () => {
  const suggest = (callId: string, items: readonly string[]): FunctionCall => ({
    callId,
    name: 'suggest_replies',
    arguments: JSON.stringify({ items }),
  });

  it('answers a second suggest_replies with NOT_OFFERED, and keeps the first options', async () => {
    const { request } = await setup({ widget: { replies: 'suggest' } });
    const { port, calls } = fakePort(
      request,
      [
        () => calling(suggest('call_1', ['Pricing', 'Support'])),
        () => calling(suggest('call_2', ['Other'])),
        () => answer('Pick one.'),
      ],
      { sendsEveryTool: true },
    );

    const result = await runTurn(port, request);

    expect(result.replies).toEqual(['Pricing', 'Support']);
    expect(outputOf(calls[2], 'call_2')).toBe(NOT_OFFERED);
  });

  it('answers suggest_replies with NOT_OFFERED when the bot’s replies are off', async () => {
    const { request } = await setup({ widget: { replies: 'suggest' } });
    const { port, calls } = fakePort(
      request,
      [() => calling(suggest('call_1', ['Pricing'])), () => answer('Hello.')],
      { sendsEveryTool: true, replies: 'off' },
    );

    const result = await runTurn(port, request);

    expect(result.replies).toBeUndefined();
    expect(outputOf(calls[1], 'call_1')).toBe(NOT_OFFERED);
  });

  it('takes a second suggest_replies on a port that holds its model to the step', async () => {
    const { request } = await setup({ widget: { replies: 'suggest' } });
    const { port } = fakePort(request, [
      () => calling(suggest('call_1', ['Pricing'])),
      () => calling(suggest('call_2', ['Other'])),
      () => answer('Pick one.'),
    ]);

    const result = await runTurn(port, request);

    expect(result.replies).toEqual(['Other']);
  });
});

describe('a turn while nobody is available (ADR-0056)', () => {
  const WORDS = {
    message: 'We answer on weekdays from 9:00.',
    link: { url: 'https://example.com/book', label: 'Book a call' },
  };
  const handoffCall: FunctionCall = {
    callId: 'call_h',
    name: 'handoff',
    arguments: '{"reason":"visitor_asked"}',
  };
  const hiding = {
    tools: [weatherTool(() => ({ tempC: 12 }))],
    handoff: { available: () => false, unavailable: { hide: true as const } },
  };
  /** The instructions, rules and offers of every call of one turn. */
  async function turnCalls(
    handoff: TurnRequest['handoff'],
    overrides: Partial<TurnPort<FakeStep>> = {},
    definition: Partial<BotDefinition> = hiding,
  ) {
    const { request, events, stored } = await setup(definition, { handoff });
    const { port, calls } = fakePort(
      request,
      [() => calling(oslo, handoffCall), () => answer('Nobody is around right now.')],
      overrides,
    );
    const result = await runTurn(port, request);
    return { result, calls, events, stored };
  }

  it('offers the tool on no step, ends every instructions with the sentence, and keeps the rule', async () => {
    const run = vi.fn(async () => ({ state: 'sent' as const }));
    const hidden = await turnCalls({ offered: true, hidden: () => true, run });
    const shown = await turnCalls({
      offered: true,
      hidden: () => false,
      run: async () => ({ state: 'unavailable' as const }),
    });
    expect(hidden.calls.map((call) => call.offer.handoff)).toEqual([false, false]);
    for (const call of hidden.calls) {
      expect(call.instructions.endsWith(`\n\n${HIDDEN_HANDOFF_RULE}`)).toBe(true);
      expect(call.instructions).toBe(`${shown.calls[0]?.instructions}\n\n${HIDDEN_HANDOFF_RULE}`);
    }
    expect(hidden.calls.map((call) => call.rule)).toEqual(shown.calls.map((call) => call.rule));
    // A call that comes anyway never runs and shows nothing.
    expect(run).not.toHaveBeenCalled();
    expect(outputOf(hidden.calls[1], 'call_h')).toBe(NOT_OFFERED);
    expect(hidden.events.filter((event) => event.type === 'handoff')).toEqual([]);
    expect(hidden.result.reason).toBe('completed');
  });

  it('keeps the instructions byte-identical while someone is available or the check is still running', async () => {
    const without = await turnCalls({
      offered: true,
      run: async () => ({ state: 'sent' as const }),
    });
    const available = await turnCalls({
      offered: true,
      hidden: () => false,
      run: async () => ({ state: 'sent' as const }),
    });
    expect(available.calls.map((call) => [call.instructions, call.rule, call.offer])).toEqual(
      without.calls.map((call) => [call.instructions, call.rule, call.offer]),
    );
    expect(without.calls[0]?.instructions).not.toContain(HIDDEN_HANDOFF_RULE);
    expect(without.calls[0]?.offer.handoff).toBe(true);
  });

  it('reads hidden once: a check that answers after the first model call leaves the tool all turn', async () => {
    let answered = false;
    const hidden = vi.fn(() => answered);
    const run = vi.fn(async () => ({ state: 'unavailable' as const, ...WORDS }));
    const { request } = await setup(hiding, { handoff: { offered: true, hidden, run } });
    const { port, calls } = fakePort(request, [
      () => {
        answered = true;
        return calling(oslo);
      },
      () => calling(handoffCall),
      () => answer('Nobody is around.'),
    ]);
    await runTurn(port, request);
    expect(hidden).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.offer.handoff)).toEqual([true, true, false]);
    expect(calls.every((call) => !call.instructions.includes(HIDDEN_HANDOFF_RULE))).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('adds no sentence when the handoffs are used up', async () => {
    const used = await turnCalls({
      offered: false,
      hidden: () => true,
      run: async () => ({ state: 'sent' as const }),
    });
    expect(used.calls.some((call) => call.instructions.includes(HIDDEN_HANDOFF_RULE))).toBe(false);
    expect(outputOf(used.calls[1], 'call_h')).toBe(handoffOutput('limited'));
  });

  it('keeps the same instructions on every step of an append-only port, and the rule for the last', async () => {
    const definition = { ...hiding, limits: { maxSteps: 2 } };
    const { calls } = await turnCalls(
      { offered: true, hidden: () => true, run: async () => ({ state: 'sent' as const }) },
      { appendOnly: true, sendsEveryTool: true },
      definition,
    );
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((call) => call.instructions)).size).toBe(1);
    expect(calls[0]?.instructions.endsWith(HIDDEN_HANDOFF_RULE)).toBe(true);
    expect(calls.map((call) => call.rule === undefined)).toEqual([true, false]);
    expect(outputOf(calls[1], 'call_h')).toBe(NOT_OFFERED);
  });

  it("carries the site's words in the final event and the call's output", async () => {
    const { events, calls } = await turnCalls(
      { offered: true, run: async () => ({ state: 'unavailable' as const, ...WORDS }) },
      {},
      { tools: hiding.tools, handoff: { available: () => false, unavailable: {} } },
    );
    expect(events.filter((event) => event.type === 'handoff')).toEqual([
      { type: 'handoff', messageId: 'msg_r', state: 'requested' },
      { type: 'handoff', messageId: 'msg_r', state: 'unavailable', ...WORDS },
    ]);
    const output = JSON.parse(outputOf(calls[1], 'call_h') ?? '{}') as Record<string, unknown>;
    expect(output).toMatchObject({ state: 'unavailable', ...WORDS });
    expect(output['note']).toContain(
      'You may repeat them, and never give the visitor another link for this.',
    );
  });

  it('sends a second requested with the words before the form of a message', async () => {
    const order: string[] = [];
    const { request } = await setup(
      { tools: hiding.tools, handoff: { available: () => false, unavailable: {} } },
      {
        handoff: {
          offered: true,
          run: async () => ({
            state: 'requested' as const,
            form: { name: 'note', handle: 'form_h', purpose: 'message' as const },
            message: WORDS.message,
          }),
        },
        emit: (event) => order.push(JSON.stringify(event)),
      },
    );
    const { port, calls } = fakePort(request, [
      () => calling(handoffCall),
      () => answer('Leave us a note.'),
    ]);
    await runTurn(port, request);
    expect(
      order
        .filter((event) => /"type":"(handoff|form)"/.test(event))
        .map((event) => JSON.parse(event)),
    ).toEqual([
      { type: 'handoff', messageId: 'msg_r', state: 'requested' },
      { type: 'handoff', messageId: 'msg_r', state: 'requested', message: WORDS.message },
      {
        type: 'form',
        messageId: 'msg_r',
        callId: 'call_h',
        name: 'note',
        handle: 'form_h',
        purpose: 'message',
      },
    ]);
    expect(JSON.parse(outputOf(calls[1], 'call_h') ?? '{}')).toMatchObject({
      state: 'requested',
      form: 'note',
      purpose: 'message',
      message: WORDS.message,
    });
  });

  it('takes a note with words appended during a step into the window, words kept in the store', async () => {
    const { request, store, stored } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    const { port, calls } = fakePort(
      request,
      [
        async () => {
          await store.append(request.conversationId, [
            handoffNote('unavailable', undefined, WORDS),
          ]);
          return calling(oslo);
        },
        () => answer('It is 12°C in Oslo.'),
      ],
      { appendOnly: true },
    );
    const result = await runTurn(port, request);
    expect(result.reason).toBe('completed');
    expect(calls).toHaveLength(2);
    const note = (await stored()).find(
      (item) => item.type === 'message' && item.role === 'developer',
    );
    expect(note && storedHandoffNote(note)).toEqual({
      kind: 'handoff',
      state: 'unavailable',
      words: WORDS,
    });
    expect(JSON.stringify(calls[1]?.items)).not.toContain('example.com/book');
  });
});

describe("the site's words in a turn, one at a time (ADR-0056)", () => {
  const link = { url: 'https://example.com/book', label: 'Book a call' };

  it('sends a second requested with a link alone before the form of a message', async () => {
    const order: ProtocolEvent[] = [];
    const { request } = await setup(
      {
        tools: [weatherTool(() => ({ tempC: 12 }))],
        handoff: { available: () => false, unavailable: {} },
      },
      {
        handoff: {
          offered: true,
          run: async () => ({
            state: 'requested' as const,
            form: { name: 'note', handle: 'form_h', purpose: 'message' as const },
            link,
          }),
        },
        emit: (event) => order.push(event),
      },
    );
    const { port } = fakePort(request, [
      () => calling({ callId: 'call_h', name: 'handoff', arguments: '{"reason":"sales"}' }),
      () => answer('Leave us a note.'),
    ]);
    await runTurn(port, request);
    expect(order.filter((event) => event.type === 'handoff')).toEqual([
      { type: 'handoff', messageId: 'msg_r', state: 'requested' },
      { type: 'handoff', messageId: 'msg_r', state: 'requested', link },
    ]);
  });

  it("tells the model which of the site's words the visitor sees", () => {
    const note = (words?: { message?: string; link?: typeof link }) =>
      (JSON.parse(handoffOutput('unavailable', undefined, undefined, words)) as { note: string })
        .note;
    const plain = note();
    expect(note({})).toBe(plain);
    expect(note({ message: 'Back at 9.' })).toBe(
      `${plain} The visitor also sees the team’s own message with this outcome. You may repeat it.`,
    );
    expect(note({ link })).toBe(
      `${plain} The visitor also sees the team’s own link with this outcome. You may repeat it, and never give the visitor another link for this.`,
    );
    expect(note({ message: 'Back at 9.', link })).toBe(
      `${plain} The visitor also sees the team’s own message and link with this outcome. You may repeat them, and never give the visitor another link for this.`,
    );
  });

  it('reads an output back with its words, and with none when it has none', () => {
    expect(readHandoffOutput({ output: handoffOutput('sent') })).toEqual({ state: 'sent' });
    expect(
      readHandoffOutput({ output: handoffOutput('unavailable', undefined, undefined, { link }) }),
    ).toEqual({ state: 'unavailable', words: { link } });
  });
});

describe('runTurn with the note of an acceptance (ADR-0050, decision 4)', () => {
  const note = consentNote({
    version: 'askdare-1',
    at: 1_798_110_000,
    locale: 'en',
    text: '3f9a1c0be2d47a65',
  });
  const noteShape = shapes([note])[0] ?? '';
  const bookTool = defineTool({
    name: 'book',
    description: 'Books a call.',
    input: z.object({}),
    approval: { summary: () => 'Book a call' },
    execute: () => ({ booked: true }),
  });

  it("stores it in the opening's one append, after the outputs of a call still waiting for approval", async () => {
    const { request, store, stored } = await setup({ tools: [bookTool] }, { consentNote: note });
    await store.append(request.conversationId, [
      visitorItem({ text: 'Book a call' }),
      { id: newItemId(), type: 'call', callId: 'call_book', name: 'book', arguments: '{}' },
    ]);
    const append = vi.spyOn(store, 'append');
    const { port, calls } = fakePort(request, [() => answer('Done.')]);

    await runTurn(port, request);

    expect(shapes(await stored())).toEqual([
      'user: Book a call',
      'call',
      'call_output',
      noteShape,
      'user: Hi',
      'assistant: Done.',
    ]);
    expect(append.mock.calls[0]?.[1].map((item) => item.type)).toEqual([
      'call_output',
      'message',
      'message',
    ]);
    expect(shapes(calls[0]?.items ?? []).slice(-2)).toEqual([noteShape, 'user: Hi']);
  });

  it("sends it right before the visitor's message in a provider store's first request", async () => {
    const { request, store } = await setup({}, { consentNote: note });
    vi.spyOn(store, 'context').mockResolvedValue({
      kind: 'provider',
      provider: 'fake',
      ref: 'conv_fake',
      version: 0,
    });
    const { port, calls } = fakePort(request, [() => answer('Hello!')]);

    await runTurn(port, request);

    expect(shapes(calls[0]?.items ?? [])).toEqual([noteShape, 'user: Hi']);
  });

  it('never goes with an answer to a card', async () => {
    const { request, store, stored } = await setup(
      { tools: [bookTool] },
      {
        consentNote: note,
        text: '',
        approval: { callId: 'call_book', name: 'book', arguments: '{}', approve: true },
      },
    );
    await store.append(request.conversationId, [
      visitorItem({ text: 'Book a call' }),
      { id: newItemId(), type: 'call', callId: 'call_book', name: 'book', arguments: '{}' },
    ]);
    const { port, calls } = fakePort(request, [() => answer('Booked.')]);

    await runTurn(port, request);

    expect((await stored()).some(isConsentNote)).toBe(false);
    expect(calls.flatMap((call) => call.items).some(isConsentNote)).toBe(false);
  });

  it('reads a consent note that a form stored during a step into its window', async () => {
    const { request, store, stored } = await setup({ tools: [weatherTool(() => ({ tempC: 12 }))] });
    const { port, calls } = fakePort(request, [
      async () => {
        await store.append(request.conversationId, [note]);
        return calling(oslo);
      },
      () => answer('It is 12°C in Oslo.'),
    ]);

    await runTurn(port, request);

    expect(shapes(await stored())).toEqual([
      'user: Hi',
      noteShape,
      'call',
      'call_output',
      'assistant: It is 12°C in Oslo.',
    ]);
    expect(shapes(calls[1]?.items ?? []).slice(0, 2)).toEqual(['user: Hi', noteShape]);
  });
});
