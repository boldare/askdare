import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { newItemId } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { TokenUsage, TurnRequest } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import type { FunctionCall, PortCall, PortStep, TurnFallback, TurnPort } from './port';
import { runTurn } from './run-turn';

/**
 * The turn loop's move to a fallback model (ADR-0047, decision 10), against two providers written
 * here: when a turn moves, and every case where it doesn't.
 */

const USAGE: TokenUsage = {
  inputTokens: 120,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 30,
  reasoningTokens: 0,
};

interface FakeStep extends PortStep {
  readonly text: string | undefined;
}

const step = (
  model: string,
  text: string | undefined,
  functionCalls: readonly FunctionCall[] = [],
): FakeStep => ({
  reason: 'completed',
  model,
  usage: USAGE,
  usageKnown: true,
  costUsd: undefined,
  lostAttempt: false,
  webSearchCalls: 0,
  searchedFiles: false,
  citedFiles: false,
  text,
  functionCalls,
  answerItemId: text === undefined ? undefined : 'msg_fake',
  textItemId: text === undefined ? undefined : 'msg_fake',
});

/** What a provider throws when it is down for a while: the fake ports call it temporary. */
class Outage extends Error {
  override readonly name = 'Outage';
}

const oslo: FunctionCall = { callId: 'call_1', name: 'get_weather', arguments: '{"city":"Oslo"}' };

type Script = (call: PortCall) => FakeStep | Promise<FakeStep>;

/**
 * A provider named `name` that answers each call with the next step of `script`. It calls an
 * `Outage` temporary, and fails the turn with the error it was given, an outage as `upstream_error`.
 */
function fakePort(
  request: TurnRequest,
  name: string,
  script: readonly Script[],
  overrides: Partial<TurnPort<FakeStep>> = {},
): { readonly port: TurnPort<FakeStep>; readonly calls: PortCall[] } {
  const calls: PortCall[] = [];
  const port: TurnPort<FakeStep> = {
    model: { provider: name, family: `${name}-model` },
    replies: 'after',
    inlineFiles: true,
    accept: () => {},
    async step(call) {
      calls.push(call);
      const next = script[calls.length - 1] ?? script.at(-1);
      if (!next) throw new Error('No step scripted.');
      const outcome = await next(call);
      if (outcome.text) {
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: outcome.text });
      }
      return outcome;
    },
    stored(outcome) {
      const items: StoredItem[] = outcome.functionCalls.map((call) => ({
        id: newItemId(),
        type: 'call',
        callId: call.callId,
        name: call.name,
        arguments: call.arguments,
      }));
      if (outcome.text !== undefined) {
        items.push({
          id: newItemId(),
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: outcome.text }],
        });
      }
      return { items, ids: new Map() };
    },
    recover: async () => undefined,
    blocked: () => false,
    temporary: (error) => error instanceof Outage,
    failure: (error) =>
      error instanceof AskdareError
        ? error
        : new AskdareError('upstream_error', { cause: `${name}: ${String(error)}` }),
    ...overrides,
  };
  return { port, calls };
}

const DOWN = 'The bot’s provider is down.';
const down = (): never => {
  throw new Outage(DOWN);
};

/** A fallback that offers `port`, with spies on what the loop tells it. */
function fallbackTo(port: TurnPort | undefined): TurnFallback & {
  readonly port: ReturnType<typeof vi.fn<() => Promise<TurnPort | undefined>>>;
  readonly moved: ReturnType<typeof vi.fn<(failure: AskdareError) => void>>;
  readonly refused: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    port: vi.fn(async () => port),
    moved: vi.fn<(failure: AskdareError) => void>(),
    refused: vi.fn<() => void>(),
  };
}

async function setup(
  definition: Partial<BotDefinition> = {},
  overrides: Partial<TurnRequest> = {},
  store: ConversationStore = memoryConversations(),
) {
  const conversationId = await store.create({ botId: 'support', owner: 'visitor:test' });
  const events: ProtocolEvent[] = [];
  const request: TurnRequest = {
    bot: createBot({ id: 'support', model: 'bot-model', instructions: 'Be brief.', ...definition }),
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

const weatherTool = () =>
  defineTool({
    name: 'get_weather',
    description: 'Current weather for a city.',
    input: z.object({ city: z.string() }),
    execute: () => ({ tempC: 12 }),
  });

/** Runs the turn and gives back what it threw. */
async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('The turn did not fail.');
}

describe('a turn whose first call fails for a while (ADR-0047, decision 10)', () => {
  it('moves to the fallback for the rest of the turn, and stores the visitor’s message once', async () => {
    const { request, events, stored } = await setup();
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [() => step('backup-model-2026', 'Hello!')]);
    fallback.port.mockResolvedValue(backup.port);
    const onStep = vi.fn();

    const result = await runTurn(bot.port, { ...moving, onStep });

    expect(result.reason).toBe('completed');
    expect(bot.calls).toHaveLength(1);
    expect(backup.calls).toHaveLength(1);
    expect(fallback.port).toHaveBeenCalledTimes(1);
    expect(fallback.moved).toHaveBeenCalledTimes(1);
    const [said] = fallback.moved.mock.calls[0] ?? [];
    expect(said).toBeInstanceOf(AskdareError);
    expect(said?.code).toBe('upstream_error');
    expect(String(said?.cause)).toContain('bot:');
    expect(fallback.refused).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: 'text.delta', messageId: 'msg_r', delta: 'Hello!' }]);
    expect(onStep).toHaveBeenCalledWith({ model: 'backup-model-2026', usage: USAGE });
    expect(shapes(await stored())).toEqual(['user: Hi', 'assistant: Hello!']);
    // The fallback's call sends what the bot's did: the window and the turn's opening.
    expect(backup.calls[0]?.items).toEqual(bot.calls[0]?.items);
    expect(backup.calls[0]?.instructions).toBe(bot.calls[0]?.instructions);
  });

  it('runs a tool round’s next step on the fallback, and ends with the fallback’s own error', async () => {
    const { request } = await setup({ tools: [weatherTool()] });
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [
      () => step('backup-model', undefined, [oslo]),
      () => step('backup-model', 'It is 12 °C.'),
    ]);
    fallback.port.mockResolvedValue(backup.port);

    expect((await runTurn(bot.port, moving)).reason).toBe('completed');
    expect([bot.calls.length, backup.calls.length]).toEqual([1, 2]);

    // The next turn tries the bot's own model first.
    const later = fakePort(moving, 'bot', [() => step('bot-model', 'Back.')]);
    expect((await runTurn(later.port, moving)).reason).toBe('completed');
    expect(later.calls).toHaveLength(1);
    expect(fallback.port).toHaveBeenCalledTimes(1);
  });

  it('reserves each later call at what the fallback can write', async () => {
    const reserveCall = vi.fn(async (_tokens: number) => true);
    const { request } = await setup(
      { tools: [weatherTool()], limits: { maxSteps: 4 } },
      { reserveCall },
    );
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(
      moving,
      'backup',
      [
        () => step('backup-model', undefined, [oslo]),
        () => step('backup-model', undefined, [{ ...oslo, callId: 'call_2' }]),
        () => step('backup-model', 'It is 12 °C.'),
      ],
      { defaultMaxOutputTokens: 4_096 },
    );
    fallback.port.mockResolvedValue(backup.port);

    expect((await runTurn(bot.port, moving)).reason).toBe('completed');
    expect(reserveCall.mock.calls).toEqual([[1_024], [7_168], [4_096], [1_024]]);
  });

  it('moves at most once: a fallback that fails ends the turn with its own error', async () => {
    const { request } = await setup();
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [
      () => {
        throw new Outage('The fallback is down too.');
      },
    ]);
    fallback.port.mockResolvedValue(backup.port);

    const error = await failure(runTurn(bot.port, moving));

    expect(error).toBeInstanceOf(AskdareError);
    expect(String((error as AskdareError).cause)).toContain('backup:');
    expect(fallback.port).toHaveBeenCalledTimes(1);
    expect(fallback.moved).toHaveBeenCalledTimes(1);
    expect(backup.calls).toHaveLength(1);
  });

  it('reads the instructions once for an append-only fallback, as for an append-only bot', async () => {
    let read = 0;
    const instructions = vi.fn(() => {
      read += 1;
      return `It is ${read} o'clock.`;
    });
    const { request } = await setup({ tools: [weatherTool()], instructions });
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(
      moving,
      'backup',
      [() => step('backup-model', undefined, [oslo]), () => step('backup-model', 'Done.')],
      { appendOnly: true },
    );
    fallback.port.mockResolvedValue(backup.port);

    await runTurn(bot.port, moving);

    const [first, second] = backup.calls.map((call) => call.instructions);
    expect(first).toBe(second);
    expect(first).not.toBe(bot.calls[0]?.instructions);
  });

  it('reserves one more call for the fallback’s first one, and holds it before the call', async () => {
    const reserveCall = vi.fn(async () => true);
    const { request } = await setup({ limits: { maxSteps: 1 } }, { reserveCall });
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [
      () => {
        expect(reserveCall).toHaveBeenCalledTimes(1);
        return step('backup-model', 'Hello!');
      },
    ]);
    fallback.port.mockResolvedValue(backup.port);

    expect((await runTurn(bot.port, moving)).reason).toBe('completed');
    expect(reserveCall).toHaveBeenCalledTimes(1);
  });

  it.each<[string, number, number | undefined, number | undefined, number[][]]>([
    [
      "its own call, and raises call 2, held at the bot's 1,024, to the fallback's 4,096",
      3,
      undefined,
      4_096,
      [[1_024], [4_096 + 3_072]],
    ],
    [
      'its own call only when call 2 is the last step anyway',
      2,
      undefined,
      4_096,
      [[1_024], [4_096]],
    ],
    [
      'its own call only when the fallback writes less than the bot',
      3,
      4_096,
      undefined,
      [[4_096], [1_024]],
    ],
  ])('reserves what the fallback can write: %s', async (_, maxSteps, bots, fallbacks, expected) => {
    const reserveCall = vi.fn(async (_tokens: number) => true);
    const { request } = await setup(
      { tools: [weatherTool()], limits: { maxSteps } },
      { reserveCall },
    );
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(
      moving,
      'bot',
      [down],
      bots === undefined ? {} : { defaultMaxOutputTokens: bots },
    );
    const backup = fakePort(
      moving,
      'backup',
      [() => step('backup-model', 'Hello!')],
      fallbacks === undefined ? {} : { defaultMaxOutputTokens: fallbacks },
    );
    fallback.port.mockResolvedValue(backup.port);

    expect((await runTurn(bot.port, moving)).reason).toBe('completed');
    expect(fallback.moved).toHaveBeenCalledTimes(1);
    expect(reserveCall.mock.calls).toEqual(expected);
  });
});

describe('a turn that stays on the bot’s model and ends with its error', () => {
  /** The bot's failure, and the fallback's port, which must stay unused. */
  async function stays(
    request: TurnRequest,
    script: readonly Script[] = [down],
    overrides: Partial<TurnPort<FakeStep>> = {},
  ) {
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', script, overrides);
    const backup = fakePort(moving, 'backup', [() => step('backup-model', 'Hello!')]);
    fallback.port.mockResolvedValue(backup.port);
    const error = await failure(runTurn(bot.port, moving));
    expect(backup.calls).toHaveLength(0);
    expect(fallback.moved).not.toHaveBeenCalled();
    return { error, fallback };
  }

  it('without a fallback', async () => {
    const { request } = await setup();
    const bot = fakePort(request, 'bot', [down]);
    const error = await failure(runTurn(bot.port, request));
    expect((error as AskdareError).code).toBe('upstream_error');
  });

  it('when the port calls the failure nothing temporary', async () => {
    const { request } = await setup();
    const { error, fallback } = await stays(request, [
      () => {
        throw new Error('Something else broke.');
      },
    ]);
    expect(String((error as AskdareError).cause)).toContain('Something else broke.');
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it.each<[string, AskdareError]>([
    ['content_blocked', new AskdareError('content_blocked')],
    ['bot_unavailable', new AskdareError('bot_unavailable')],
    [
      'a conversation too long',
      new AskdareError('invalid_input', { key: 'error.conversationTooLong' }),
    ],
  ])('after %s, which no port calls temporary', async (_, thrown) => {
    const { request } = await setup();
    const { error, fallback } = await stays(request, [
      () => {
        throw thrown;
      },
    ]);
    expect(error).toBe(thrown);
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('after a refusal, which isn’t a failure at all', async () => {
    const { request } = await setup();
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const refused = { ...step('bot-model', 'I can’t help with that.'), reason: 'content_filter' };
    const bot = fakePort(moving, 'bot', [() => refused as FakeStep]);
    expect((await runTurn(bot.port, moving)).reason).toBe('content_filter');
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('on step 2, after a tool ran', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const tool = defineTool({
      name: 'get_weather',
      description: 'Current weather for a city.',
      input: z.object({ city: z.string() }),
      execute,
    });
    const { request } = await setup({ tools: [tool] });
    const { fallback } = await stays(request, [() => step('bot-model', undefined, [oslo]), down]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('in a turn that answers an approval card', async () => {
    const card: FunctionCall = { callId: 'call_b', name: 'book_call', arguments: '{"day":"Fri"}' };
    const { request, store } = await setup({
      tools: [
        defineTool({
          name: 'book_call',
          description: 'Books a call.',
          input: z.object({ day: z.string() }),
          approval: { summary: ({ day }) => `Book a call on ${day}` },
          execute: () => ({ booked: true }),
        }),
      ],
    });
    await store.append(request.conversationId, [
      { id: newItemId(), type: 'message', role: 'user', parts: [{ type: 'text', text: 'Book' }] },
      { id: newItemId(), type: 'call', ...card },
    ]);
    const { fallback } = await stays({
      ...request,
      text: '',
      approval: { ...card, approve: false },
    });
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('in a conversation that a provider store keeps', async () => {
    const items = memoryConversations();
    const kept: ConversationStore = {
      ...items,
      create: (owner, signal) => items.create(owner, signal),
      context: async () => ({ kind: 'provider', provider: 'openai', ref: 'conv_1', version: 0 }),
    };
    const { request } = await setup({}, {}, kept);
    const { fallback } = await stays(request);
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('in a window that starts at a compaction item', async () => {
    const { request, store } = await setup();
    await store.append(request.conversationId, [
      {
        id: newItemId(),
        type: 'message',
        role: 'user',
        parts: [{ type: 'text', text: 'Earlier' }],
      },
      {
        id: newItemId(),
        type: 'native',
        provider: 'bot',
        family: 'bot-model',
        kind: 'compaction',
        data: { summary: 'opaque' },
      },
    ]);
    const { fallback } = await stays(request);
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('once the turn’s deadline passed', async () => {
    const deadline = new AbortController();
    const { request } = await setup({}, { signal: deadline.signal });
    const { fallback } = await stays(request, [
      () => {
        deadline.abort(new DOMException('The turn took too long.', 'TimeoutError'));
        throw new Outage('Too late.');
      },
    ]);
    expect(fallback.port).not.toHaveBeenCalled();
  });

  it('once the deadline passed while the fallback was looked up', async () => {
    const deadline = new AbortController();
    const reserveCall = vi.fn(async () => true);
    const { request } = await setup({}, { signal: deadline.signal, reserveCall });
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [() => step('backup-model', 'Hello!')]);
    fallback.port.mockImplementation(async () => {
      deadline.abort(new DOMException('The turn took too long.', 'TimeoutError'));
      return backup.port;
    });

    await failure(runTurn(bot.port, moving));

    expect(fallback.port).toHaveBeenCalledTimes(1);
    expect(reserveCall).not.toHaveBeenCalled();
    expect(fallback.moved).not.toHaveBeenCalled();
    expect(backup.calls).toHaveLength(0);
  });

  it('when the fallback has no port', async () => {
    const { request } = await setup();
    const fallback = fallbackTo(undefined);
    const bot = fakePort(request, 'bot', [down]);
    const error = await failure(runTurn(bot.port, { ...request, fallback }));
    expect(String((error as AskdareError).cause)).toContain('bot:');
    expect(fallback.port).toHaveBeenCalledTimes(1);
    expect(fallback.moved).not.toHaveBeenCalled();
  });

  it('when the fallback’s port refuses the stored conversation, which it reports', async () => {
    const { request } = await setup();
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [() => step('backup-model', 'Hello!')], {
      accept: () => {
        throw new AskdareError('bot_unavailable', { cause: 'Backup keeps no such conversations.' });
      },
    });
    fallback.port.mockResolvedValue(backup.port);

    const error = await failure(runTurn(bot.port, moving));

    expect(String((error as AskdareError).cause)).toContain('bot:');
    expect(fallback.refused).toHaveBeenCalledTimes(1);
    expect(fallback.moved).not.toHaveBeenCalled();
    expect(backup.calls).toHaveLength(0);
  });

  it.each<[string, () => Promise<boolean>]>([
    ['resolves false', async () => false],
    [
      'throws',
      async () => {
        throw new Error('The limits store is down.');
      },
    ],
  ])('when the budget for the fallback’s call %s', async (_, reserve) => {
    const reserveCall = vi.fn(reserve);
    const { request } = await setup({ limits: { maxSteps: 1 } }, { reserveCall });
    const { error, fallback } = await stays(request);
    // The bot's own failure, not the limits store's.
    expect(String((error as AskdareError).cause)).toBe(`bot: ${new Outage(DOWN)}`);
    expect(fallback.port).toHaveBeenCalledTimes(1);
    expect(reserveCall).toHaveBeenCalledTimes(1);
  });

  it('when the budget refuses what the fallback can write, though it held the bot’s next call', async () => {
    const reserveCall = vi.fn(async (tokens: number) => tokens <= 1_024);
    const { request } = await setup(
      { tools: [weatherTool()], limits: { maxSteps: 3 } },
      { reserveCall },
    );
    const fallback = fallbackTo(undefined);
    const moving: TurnRequest = { ...request, fallback };
    const bot = fakePort(moving, 'bot', [down]);
    const backup = fakePort(moving, 'backup', [() => step('backup-model', 'Hello!')], {
      defaultMaxOutputTokens: 4_096,
    });
    fallback.port.mockResolvedValue(backup.port);

    const error = await failure(runTurn(bot.port, moving));

    expect((error as AskdareError).code).toBe('upstream_error');
    expect(String((error as AskdareError).cause)).toContain('bot:');
    expect(reserveCall.mock.calls).toEqual([[1_024], [7_168]]);
    expect(fallback.moved).not.toHaveBeenCalled();
    expect(backup.calls).toHaveLength(0);
  });
});
