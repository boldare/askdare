import { describe, expect, it, vi } from 'vitest';
import { type Bot, createBot } from '../bot/define-bot';
import { newItemId } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import { type FakeConversations, fakeConversations } from '../conversations/testing/fake-store';
import { AskdareError } from '../errors';
import type {
  FallbackTarget,
  ModelGateway,
  StepRecord,
  TokenUsage,
  TurnRequest,
  TurnResult,
} from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { memoryTurnLog } from '../resume/memory-turn-log';
import { turnKey } from '../resume/turn-key';
import type { TurnEventLog } from '../resume/turn-log';
import type { PortStep, TurnPort } from '../turn/port';
import { runTurn } from '../turn/run-turn';
import { GatewayUnavailableError } from './gateway-unavailable';
import {
  STREAM_HEADERS,
  type StreamTurnOptions,
  streamTurn,
  type TurnRecordInput,
} from './stream-turn';
import type { ChatTranscriptReport } from './transcript-report';
import type { ChatUsageReport } from './usage-report';

const bot: Bot = {
  ...createBot({ id: 'support', model: 'test-model', instructions: 'Be brief.' }),
  limits: {
    ...createBot({ id: 'support', model: 'test-model', instructions: 'x' }).limits,
    maxOutputTokens: 256,
    maxInputChars: 1000,
    maxSteps: 3,
    turnTimeoutMs: 5_000,
  },
};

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function fakeGateway(runTurn: (request: TurnRequest) => Promise<TurnResult>): ModelGateway & {
  /** The conversations the turn created, as `bot/owner`. */
  readonly created: string[];
  requests: TurnRequest[];
  conversations: FakeConversations;
} {
  const conversations = fakeConversations();
  const requests: TurnRequest[] = [];
  return {
    get created() {
      return conversations.created.map(({ botId, owner }) => `${botId}/${owner}`);
    },
    requests,
    conversations,
    uploadFile: async () => 'file-1',
    deleteFiles: async () => {},
    transcribe: async () => ({ text: '', seconds: 0 }),
    diagnose: async () => [],
    runTurn: (request) => {
      requests.push(request);
      return runTurn(request);
    },
  };
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<{
  raw: string;
  events: ProtocolEvent[];
}> {
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const events: ProtocolEvent[] = [];
  let raw = '';
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    raw += text;
    for (const frame of parser.push(text)) {
      const result = decodeEvent(frame);
      if (result.ok) events.push(result.event);
    }
  }
  return { raw, events };
}

function options(overrides: Partial<StreamTurnOptions> = {}): StreamTurnOptions {
  let id = 0;
  const gateway = overrides.gateway ?? fakeGateway(async () => COMPLETED);
  return {
    gateway,
    conversations:
      (gateway as Partial<ReturnType<typeof fakeGateway>>).conversations ?? fakeConversations(),
    owner: 'visitor:visitor-1',
    bot,
    text: 'Hello',
    context: { locale: 'en' },
    version: 'default',
    visitorId: 'visitor-1',
    signal: new AbortController().signal,
    issueResumeToken: async (conversationId) => `resume:${conversationId}`,
    pseudonym: async (value) => `hmac(${value})`,
    onError: () => {},
    generateId: () => `id_${++id}`,
    ...overrides,
  };
}

describe('streamTurn', () => {
  it('sends a comment before anything else and a full event sequence', async () => {
    const gateway = fakeGateway(async (request) => {
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hi!' });
      return COMPLETED;
    });
    const onUsage = vi.fn();
    const { raw, events } = await collect(streamTurn(options({ gateway, settle: onUsage })));

    expect(raw.startsWith(': ok\n\n')).toBe(true);
    expect(events).toEqual([
      { type: 'conversation.created', resumeToken: 'resume:conv_new' },
      { type: 'user.ack', messageId: 'id_1' },
      { type: 'message.start', messageId: 'id_2' },
      { type: 'text.delta', messageId: 'id_2', delta: 'Hi!' },
      { type: 'message.end', messageId: 'id_2', reason: 'completed', ai: true },
    ]);
    expect(gateway.created).toEqual(['support/visitor:visitor-1']);
    expect(onUsage).toHaveBeenCalledWith(COMPLETED.usage, 'conv_new', COMPLETED.usage.inputTokens);
  });

  it('marks no answer when the bot turns marking off, and still reports it as AI (ADR-0045)', async () => {
    const gateway = fakeGateway(async (request) => {
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hi!' });
      return COMPLETED;
    });
    const reports: ChatTranscriptReport[] = [];
    const { events } = await collect(
      streamTurn(
        options({
          gateway,
          bot: { ...bot, transparency: { marking: false, selfDisclosure: true } },
          transcript: (report) => void reports.push(report),
        }),
      ),
    );
    expect(events.at(-1)).toEqual({
      type: 'message.end',
      messageId: 'id_2',
      reason: 'completed',
    });
    await vi.waitFor(() => expect(reports).toMatchObject([{ ai: true, model: 'test-model' }]));
  });

  it('sends the cleaned-up reply options before the end of the answer, or none', async () => {
    const offering = (replies: readonly string[]) =>
      fakeGateway(async () => ({ ...COMPLETED, replies }));
    const { events } = await collect(
      streamTurn(
        options({
          gateway: offering([
            '  Yes,\n book it ',
            'Yes, book it',
            'See https://example.com',
            'x'.repeat(81),
            'Show prices',
            'Talk to a person',
            'Something else',
            'One too many',
          ]),
        }),
      ),
    );
    expect(events.slice(-2)).toEqual([
      {
        type: 'replies',
        messageId: 'id_2',
        items: ['Yes, book it', 'Show prices', 'Talk to a person', 'Something else'],
      },
      { type: 'message.end', messageId: 'id_2', reason: 'completed' },
    ]);
    const none = await collect(
      streamTurn(options({ gateway: offering(['www.example.com', ' ']) })),
    );
    expect(none.events.map((event) => event.type)).not.toContain('replies');
  });

  it('passes at most four UI payloads per answer, each call once, and logs the dropped tool once', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gateway = fakeGateway(async (request) => {
      for (const callId of ['c1', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']) {
        request.emit({
          type: 'tool.ui',
          messageId: request.messageId,
          callId,
          name: 'find_slots',
          data: { callId },
        });
      }
      return COMPLETED;
    });
    const { events } = await collect(streamTurn(options({ gateway })));
    expect(events.flatMap((event) => (event.type === 'tool.ui' ? [event.callId] : []))).toEqual([
      'c1',
      'c2',
      'c3',
      'c4',
    ]);
    const drops = logged.mock.calls.filter((args) => String(args[0]).includes('at most 4'));
    expect(drops).toEqual([
      ['[askdare] ui of tool "find_slots" was dropped: an answer shows at most 4.'],
    ]);
    logged.mockRestore();
  });

  it('continues an existing conversation without creating a new one', async () => {
    const gateway = fakeGateway(async () => COMPLETED);
    const { events } = await collect(streamTurn(options({ gateway, conversationId: 'conv_old' })));
    expect(gateway.created).toEqual([]);
    expect(gateway.requests[0]?.conversationId).toBe('conv_old');
    expect(events.map((event) => event.type)).toEqual(['user.ack', 'message.start', 'message.end']);
    // A fresh handle, so an active conversation stays reachable 30 days after its last message.
    expect(events.at(-1)).toMatchObject({ type: 'message.end', resumeToken: 'resume:conv_old' });
  });

  it("passes a pseudonym of the visitor's ID as the safety identifier", async () => {
    const gateway = fakeGateway(async () => COMPLETED);
    await collect(streamTurn(options({ gateway })));
    expect(gateway.requests[0]?.safetyIdentifier).toBe('hmac(visitor-1)');
  });

  it('sends heartbeats while the model is slow', async () => {
    const gateway = fakeGateway(async () => {
      await sleep(60);
      return COMPLETED;
    });
    const { raw } = await collect(streamTurn(options({ gateway, heartbeatIntervalMs: 10 })));
    expect(raw.match(/: ping\n\n/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('turns gateway failures into a client-safe error event and reports them', async () => {
    const onError = vi.fn();
    const failure = new AskdareError('upstream_error', { retryAfterMs: 1000, cause: 'secret' });
    const gateway = fakeGateway(async () => {
      throw failure;
    });
    const { events } = await collect(streamTurn(options({ gateway, onError })));
    expect(events.at(-1)).toEqual({
      type: 'error',
      code: 'upstream_error',
      key: 'error.upstream_error',
      message: failure.message,
      retryAfterMs: 1000,
    });
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it('hides unexpected errors behind internal_error', async () => {
    const gateway = fakeGateway(async () => {
      throw new Error('database password is hunter2');
    });
    const { raw, events } = await collect(streamTurn(options({ gateway })));
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'internal_error' });
    expect(raw).not.toContain('hunter2');
  });

  it('enforces the bot deadline', async () => {
    const gateway = fakeGateway(
      (request) =>
        new Promise((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason));
        }),
    );
    const slowBot: Bot = { ...bot, limits: { ...bot.limits, turnTimeoutMs: 30 } };
    const { events } = await collect(streamTurn(options({ gateway, bot: slowBot })));
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
  });

  it('finishes a started turn after the visitor leaves and reports its real usage', async () => {
    const visitor = new AbortController();
    const onUsage = vi.fn();
    const onError = vi.fn();
    let work: Promise<unknown> | undefined;
    const gateway = fakeGateway(async (request) => {
      visitor.abort();
      await sleep(20);
      expect(request.signal.aborted).toBe(false);
      return {
        ...COMPLETED,
        usage: {
          inputTokens: 40,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 7,
          reasoningTokens: 0,
        },
      };
    });
    const stream = streamTurn(
      options({
        gateway,
        signal: visitor.signal,
        settle: onUsage,
        onError,
        waitUntil: (promise) => {
          work = promise;
        },
      }),
    );
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    await work;
    expect(onUsage).toHaveBeenCalledWith(
      {
        inputTokens: 40,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 7,
        reasoningTokens: 0,
      },
      'conv_new',
      40,
    );
    expect(onError).not.toHaveBeenCalled();
  });

  it('settles with the input of the last model call as the history', async () => {
    const step = (input: number) => ({ ...COMPLETED.usage, inputTokens: input });
    const gateway = fakeGateway(async (request) => {
      request.onStep?.({ model: undefined, usage: step(100) });
      request.onStep?.({ model: undefined, usage: step(120) });
      request.onStep?.({ model: undefined, usage: step(140) });
      return { ...COMPLETED, usage: step(360) };
    });
    const settle = vi.fn();
    await collect(streamTurn(options({ gateway, settle })));
    expect(settle).toHaveBeenCalledWith(step(360), 'conv_new', 140);
  });

  it('reports the turn once its stream has ended: tokens, steps, tools, searches and pseudonyms', async () => {
    const step = { ...COMPLETED.usage, cacheWriteTokens: 3, reasoningTokens: 2 };
    const gateway = fakeGateway(async (request) => {
      request.onStep?.({ model: 'test-model-2026', usage: step, webSearchCalls: 1 });
      request.onToolCall?.({
        name: 'lookup',
        startedAt: 1,
        durationMs: 4,
        outcome: 'ok',
        kind: 'http',
        status: 200,
      });
      request.onStep?.({ model: 'test-model-2026', usage: step, webSearchCalls: 2 });
      return COMPLETED;
    });
    const reports: ChatUsageReport[] = [];
    let work: Promise<unknown> | undefined;
    await collect(
      streamTurn(
        options({
          gateway,
          report: (report) => {
            reports.push(report);
          },
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      ),
    );
    await work;
    expect(reports).toEqual([
      {
        bot: 'support',
        version: 'default',
        source: 'chat',
        model: 'test-model-2026',
        conversation: 'hmac(conversation:conv_new)',
        visitor: 'hmac(visitor-1)',
        startedAt: expect.any(Number),
        durationMs: expect.any(Number),
        outcome: 'completed',
        finishReason: 'completed',
        usage: {
          inputTokens: 20,
          cachedInputTokens: 0,
          cacheWriteTokens: 6,
          outputTokens: 10,
          reasoningTokens: 4,
        },
        steps: 2,
        tools: [
          { name: 'lookup', startedAt: 1, durationMs: 4, outcome: 'ok', kind: 'http', status: 200 },
        ],
        webSearchCalls: 3,
      },
    ]);
  });

  it('reports what the provider charged only when the whole turn is covered (ADR-0042)', async () => {
    const charged = async (
      costs: readonly (number | undefined)[],
      end: () => TurnResult = () => COMPLETED,
    ): Promise<ChatUsageReport | undefined> => {
      const gateway: ModelGateway = {
        ...fakeGateway(async (request) => {
          for (const costUsd of costs) {
            request.onStep?.({ model: 'test-model', usage: COMPLETED.usage, costUsd });
          }
          return end();
        }),
        provider: 'openrouter',
      };
      let reported: ChatUsageReport | undefined;
      let work: Promise<unknown> | undefined;
      await collect(
        streamTurn(
          options({
            gateway,
            report: (report) => {
              reported = report;
            },
            waitUntil: (promise) => {
              work = promise;
            },
          }),
        ),
      );
      await work;
      return reported;
    };

    const whole = await charged([0.25, 0.5]);
    expect(whole).toMatchObject({ costUsd: 0.75, provider: 'openrouter' });
    expect(await charged([0, 0])).toMatchObject({ costUsd: 0 });
    // A call that says nothing would make it a partial sum, and so could a turn that broke off.
    expect(await charged([0.25, undefined, 0.5])).not.toHaveProperty('costUsd');
    const failed = await charged([0.25], () => {
      throw new AskdareError('upstream_error');
    });
    expect(failed).toMatchObject({ outcome: 'failed', steps: 1 });
    expect(failed).not.toHaveProperty('costUsd');
  });

  it("reports each model's part of a turn where a call ran on more than one model", async () => {
    const reported = async (steps: readonly StepRecord[]): Promise<ChatUsageReport | undefined> => {
      const gateway = fakeGateway(async (request) => {
        for (const step of steps) request.onStep?.(step);
        return COMPLETED;
      });
      let report: ChatUsageReport | undefined;
      let work: Promise<unknown> | undefined;
      await collect(
        streamTurn(
          options({
            gateway,
            report: (each) => {
              report = each;
            },
            waitUntil: (promise) => {
              work = promise;
            },
          }),
        ),
      );
      await work;
      return report;
    };
    const used = (n: number) => ({
      inputTokens: 10 * n,
      cachedInputTokens: n,
      cacheWriteTokens: 0,
      outputTokens: 2 * n,
      reasoningTokens: 0,
    });
    // A step that handed over, then one on the model that answered.
    const handedOver = await reported([
      {
        model: 'model-b',
        usage: used(3),
        byModel: [
          { model: 'model-a', usage: used(1) },
          { model: 'model-b', usage: used(2) },
        ],
      },
      { model: 'model-b', usage: used(4) },
    ]);
    expect(handedOver).toMatchObject({
      model: 'model-b',
      usage: used(7),
      usageByModel: [
        { model: 'model-a', usage: used(1) },
        { model: 'model-b', usage: used(6) },
      ],
    });
    // A step without a model counts under the bot's.
    expect(
      (
        await reported([
          { model: undefined, usage: used(1) },
          {
            model: 'model-b',
            usage: used(3),
            byModel: [
              { model: 'model-a', usage: used(1) },
              { model: 'model-b', usage: used(2) },
            ],
          },
        ])
      )?.usageByModel,
    ).toEqual([
      { model: 'test-model', usage: used(1) },
      { model: 'model-a', usage: used(1) },
      { model: 'model-b', usage: used(2) },
    ]);
    // Steps on two models, none of which split: as before.
    const plain = await reported([
      { model: 'model-a', usage: used(1) },
      { model: 'model-b', usage: used(2) },
    ]);
    expect(plain).toMatchObject({ model: 'model-b', usage: used(3) });
    expect(plain).not.toHaveProperty('usageByModel');
    // More models than a store takes.
    const many = Array.from({ length: 9 }, (_, index) => ({
      model: `model-${index}`,
      usage: used(1),
    }));
    const tooMany = await reported([{ model: 'model-8', usage: used(9), byModel: many }]);
    expect(tooMany).toMatchObject({ usage: used(9) });
    expect(tooMany).not.toHaveProperty('usageByModel');
  });

  it('records what is known of a turn that broke off, as a part (code review)', async () => {
    const recorded = async (
      play: (request: TurnRequest) => TurnResult,
      provider: string | undefined = 'openrouter',
    ) => {
      const records: TurnRecordInput[] = [];
      let work: Promise<unknown> | undefined;
      const gateway = {
        ...fakeGateway(async (request) => play(request)),
        ...(provider ? { provider } : {}),
      };
      await collect(
        streamTurn(
          options({
            gateway,
            record: async (turn) => {
              records.push(turn);
            },
            waitUntil: (promise) => {
              work = promise;
            },
          }),
        ),
      );
      await work;
      return records[0];
    };
    const call = (request: TurnRequest, costUsd?: number, more: object = {}) => {
      request.onModelCall?.();
      request.onStep?.({ model: 'test-model', usage: COMPLETED.usage, costUsd, ...more });
    };
    const breakOff = (request: TurnRequest): never => {
      request.onModelCall?.();
      throw new AskdareError('upstream_error');
    };

    const whole = await recorded((request) => {
      call(request, 0.25);
      return COMPLETED;
    });
    expect(whole?.charged).toEqual({ costUsd: 0.25 });
    expect((await recorded(breakOff))?.charged).toEqual({ costPartial: true });
    const second = await recorded((request) => {
      call(request, 0.25);
      return breakOff(request);
    });
    expect(second?.charged).toEqual({ costUsd: 0.25, costPartial: true });
    expect(second?.usage).not.toHaveProperty('costUsd');
    const retried = await recorded((request) => {
      call(request, 0.25, { costPartial: true });
      return COMPLETED;
    });
    expect(retried?.charged).toEqual({ costUsd: 0.25, costPartial: true });
    expect(retried?.usage).not.toHaveProperty('costUsd');
    // Failed before any model call: there is nothing it could have been billed for.
    const early = await recorded(() => {
      throw new AskdareError('bot_unavailable');
    });
    expect(early?.charged).toEqual({});
    // On a key of the app's own at the upstream, no call reports a charge: the app's prices apply.
    const own = await recorded((request) => {
      call(request);
      return COMPLETED;
    });
    expect(own?.charged).toEqual({});
    expect((await recorded(breakOff, ''))?.charged).toBeUndefined();
  });

  it('settles as partial when the usage of any model call is missing', async () => {
    const settled = async (missing: boolean): Promise<unknown> => {
      const settle = vi.fn();
      const gateway = fakeGateway(async (request) => {
        const { usage } = COMPLETED;
        request.onStep?.({ model: 'm', usage, ...(missing ? { usageMissing: true } : {}) });
        request.onStep?.({ model: 'm', usage });
        return COMPLETED;
      });
      await collect(streamTurn(options({ gateway, settle })));
      return settle.mock.calls[0]?.[0];
    };
    expect(await settled(true)).toEqual({ ...COMPLETED.usage, partial: true });
    expect(await settled(false)).toEqual(COMPLETED.usage);
  });

  it('limits remote calls per turn before taking them from the day (ADR-0038)', async () => {
    let answers: boolean[] = [];
    const gateway = fakeGateway(async (request) => {
      const remoteCall = request.remoteCall;
      if (!remoteCall) throw new Error('no remote call limit');
      answers = await Promise.all(Array.from({ length: 7 }, () => remoteCall()));
      return COMPLETED;
    });
    let day = 4;
    const takeRemoteCall = vi.fn(async () => {
      day -= 1;
      return day >= 0;
    });
    const limited: Bot = {
      ...bot,
      limits: { ...bot.limits, remoteCalls: { ...bot.limits.remoteCalls, perTurn: 5 } },
    };
    await collect(streamTurn(options({ gateway, bot: limited, takeRemoteCall })));
    // Five for the turn, of which the day had four; the turn's limit refused the rest uncounted.
    expect(answers).toEqual([true, true, true, true, false, false, false]);
    expect(takeRemoteCall).toHaveBeenCalledTimes(5);
    // Without daily limits (the eval path's are its own), the turn's limit still holds.
    await collect(streamTurn(options({ gateway, bot: limited })));
    expect(answers).toEqual([true, true, true, true, true, false, false]);
  });

  it('reports a failed turn with what it spent before failing', async () => {
    const gateway = fakeGateway(async (request) => {
      request.onStep?.({ model: undefined, usage: COMPLETED.usage });
      throw new AskdareError('upstream_error');
    });
    const report = vi.fn();
    let work: Promise<unknown> | undefined;
    await collect(
      streamTurn(
        options({
          gateway,
          conversationId: 'conv_old',
          report,
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      ),
    );
    await work;
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'test-model',
        conversation: 'hmac(conversation:conv_old)',
        outcome: 'failed',
        errorCode: 'upstream_error',
        usage: COMPLETED.usage,
        steps: 1,
      }),
    );
    expect(report.mock.calls[0]?.[0]).not.toHaveProperty('finishReason');
  });

  it('logs a failing usage hook by name only and still ends the answer', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let work: Promise<unknown> | undefined;
    const { events } = await collect(
      streamTurn(
        options({
          report: () => {
            throw new TypeError('secret detail');
          },
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      ),
    );
    await work;
    expect(events.at(-1)).toMatchObject({ type: 'message.end' });
    expect(consoleError).toHaveBeenCalledWith('[askdare] the onUsage hook failed: TypeError');
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret detail');
    consoleError.mockRestore();
  });

  it('reports nothing when the visitor left before anything was spent', async () => {
    const visitor = new AbortController();
    visitor.abort();
    const report = vi.fn();
    let work: Promise<unknown> | undefined;
    await collect(
      streamTurn(
        options({
          signal: visitor.signal,
          report,
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      ),
    );
    await work;
    expect(report).not.toHaveBeenCalled();
  });

  it('calls nothing upstream when the visitor left before the turn started', async () => {
    const visitor = new AbortController();
    visitor.abort();
    const gateway = fakeGateway(async () => COMPLETED);
    await collect(streamTurn(options({ gateway, signal: visitor.signal })));
    expect(gateway.created).toEqual([]);
    expect(gateway.requests).toEqual([]);
  });

  it('deletes a new conversation when the visitor leaves while its handle is issued', async () => {
    const visitor = new AbortController();
    const gateway = fakeGateway(async () => COMPLETED);
    await collect(
      streamTurn(
        options({
          gateway,
          signal: visitor.signal,
          issueResumeToken: async (id) => {
            visitor.abort();
            return `resume:${id}`;
          },
        }),
      ),
    );
    expect(gateway.conversations.deleted).toEqual(['conv_new']);
    expect(gateway.requests).toEqual([]);
  });

  it('still streams when keeping the turn alive is not possible', async () => {
    const { events } = await collect(
      streamTurn(
        options({
          waitUntil: () => {
            throw new Error('after() outside a request scope');
          },
        }),
      ),
    );
    expect(events.at(-1)).toMatchObject({ type: 'message.end' });
  });

  it('deletes a new conversation whose handle never reached the visitor', async () => {
    const visitor = new AbortController();
    const gateway = fakeGateway(async () => COMPLETED);
    const conversations = fakeConversations({
      id: () => {
        visitor.abort();
        return 'conv_orphan';
      },
    });
    await collect(streamTurn(options({ gateway, conversations, signal: visitor.signal })));
    expect(conversations.deleted).toEqual(['conv_orphan']);
    expect(gateway.requests).toEqual([]);
  });

  describe('transcript', () => {
    /** Runs one turn and waits for its after-the-response work, hooks included. */
    async function turn(overrides: Partial<StreamTurnOptions>): Promise<{
      events: ProtocolEvent[];
      reports: ChatTranscriptReport[];
    }> {
      const reports: ChatTranscriptReport[] = [];
      let work: Promise<unknown> | undefined;
      const { events } = await collect(
        streamTurn(
          options({
            transcript: (report) => {
              reports.push(report);
            },
            waitUntil: (promise) => {
              work = promise;
            },
            ...overrides,
          }),
        ),
      );
      await work;
      return { events, reports };
    }

    const answering = fakeGateway(async (request) => {
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'See ' });
      request.emit({
        type: 'tool.ui',
        messageId: request.messageId,
        callId: 'c1',
        name: 'card',
        data: {},
      });
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'the docs [1].' });
      request.emit({
        type: 'citation',
        messageId: request.messageId,
        index: 1,
        title: 'Docs',
        url: 'https://example.com/docs',
      });
      return { ...COMPLETED, reason: 'max_steps', answerItemId: 'msg_answer', replies: ['More'] };
    });

    it('is called once per turn with the text and the answer the visitor saw', async () => {
      const identity = { id: 'user-7', claims: {} };
      const { reports } = await turn({
        gateway: answering,
        conversationId: 'conv_old',
        text: 'Where are the docs?',
        attachments: [{ fileId: 'file-1', kind: 'image' }],
        context: { locale: 'en', identity },
      });
      expect(reports).toEqual([
        {
          bot: 'support',
          version: 'default',
          visitor: 'hmac(user:user-7)',
          identity,
          conversationId: 'conv_old',
          itemId: 'msg_answer',
          startedAt: expect.any(Number),
          model: 'test-model',
          input: 'Where are the docs?',
          attachments: 1,
          answer: 'See the docs [1].',
          ai: true,
          citations: [{ index: 1, title: 'Docs', url: 'https://example.com/docs' }],
          reason: 'max_steps',
        },
      ]);
    });

    it('gives the same start time and visitor as the usage report', async () => {
      const usage: ChatUsageReport[] = [];
      const { reports } = await turn({
        report: (report) => {
          usage.push(report);
        },
      });
      expect(reports[0]).toMatchObject({
        startedAt: usage[0]?.startedAt,
        visitor: usage[0]?.visitor,
        conversationId: 'conv_new',
        answer: '',
        citations: [],
      });
      expect(reports[0]).not.toHaveProperty('identity');
      expect(reports[0]).not.toHaveProperty('check');
    });

    it('still reports the answer of a visitor who left: it is in the conversation', async () => {
      const visitor = new AbortController();
      const gateway = fakeGateway(async (request) => {
        visitor.abort();
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Done.' });
        return COMPLETED;
      });
      const { reports } = await turn({ gateway, signal: visitor.signal });
      expect(reports).toMatchObject([{ answer: 'Done.', reason: 'completed' }]);
    });

    it('is not called for a turn that failed or never started', async () => {
      const failing = fakeGateway(async (request) => {
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Half' });
        throw new AskdareError('upstream_error');
      });
      expect((await turn({ gateway: failing })).reports).toEqual([]);
      const visitor = new AbortController();
      visitor.abort();
      expect((await turn({ signal: visitor.signal })).reports).toEqual([]);
    });

    it("doesn't let a slow hook hold the answer or the conversation", async () => {
      let finish: () => void = () => {};
      const slow = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const released = vi.fn(async () => {});
      let work: Promise<unknown> | undefined;
      const { events } = await collect(
        streamTurn(
          options({
            gateway: answering,
            conversationId: 'conv_old',
            lockConversation: async () => released,
            transcript: () => slow,
            waitUntil: (promise) => {
              work = promise;
            },
          }),
        ),
      );
      expect(events.at(-1)).toMatchObject({ type: 'message.end', reason: 'max_steps' });
      await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
      finish();
      await work;
    });

    it('reports a throwing hook to onError by its name only, and still ends the answer', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const errors: AskdareError[] = [];
      const usage = vi.fn();
      const { events } = await turn({
        text: 'my secret question',
        transcript: () => {
          throw new RangeError('could not store "my secret question"');
        },
        report: usage,
        onError: (error) => errors.push(error),
      });
      expect(events.at(-1)).toMatchObject({ type: 'message.end' });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ code: 'internal_error' });
      expect(errors[0]?.message).toBe('The onTranscript hook failed: RangeError.');
      expect(errors[0]?.cause).toBeUndefined();
      expect(JSON.stringify([errors, consoleError.mock.calls])).not.toContain('secret');
      // The other hooks still run.
      expect(usage).toHaveBeenCalledOnce();
      consoleError.mockRestore();
    });

    it('runs the turn and the other hooks as before when no hook is set', async () => {
      const usage = vi.fn();
      const { events } = await turn({ gateway: answering, transcript: undefined, report: usage });
      expect(events.at(-1)).toMatchObject({ type: 'message.end' });
      expect(usage).toHaveBeenCalledOnce();
    });

    it('logs a throwing hook by its name only when there is no onError', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      await turn({
        text: 'my secret question',
        onError: undefined,
        transcript: () => {
          throw new TypeError('my secret question');
        },
      });
      expect(consoleError.mock.calls).toEqual([
        ['[askdare] The onTranscript hook failed: TypeError.'],
      ]);
      consoleError.mockRestore();
    });
  });

  describe('turn log (ADR-0027)', () => {
    const answering = fakeGateway(async (request) => {
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hi' });
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: ' there' });
      return COMPLETED;
    });
    const keyOf = (messageId: string, conversationId = 'conv_new'): Promise<string> =>
      turnKey(async (value) => `hmac(${value})`, bot.id, conversationId, messageId);

    /** Runs a turn to the end of its `waitUntil` work, so every batch is in the log. */
    const logged = async (
      overrides: Partial<StreamTurnOptions>,
    ): Promise<{ raw: string; events: ProtocolEvent[] }> => {
      let work: Promise<unknown> | undefined;
      const result = await collect(
        streamTurn(
          options({
            gateway: answering,
            ...overrides,
            waitUntil: (promise) => {
              work = promise;
            },
          }),
        ),
      );
      await work;
      return result;
    };

    it('logs every event under the answer’s key, numbered as its frame', async () => {
      const log = memoryTurnLog();
      const { raw, events } = await logged({ resume: log });
      expect(raw).toContain('id: 1\nevent: conversation.created\n');
      expect(raw).toContain('id: 6\nevent: message.end\n');
      const entries = await log.read(await keyOf('id_2'), 0);
      expect(entries).toEqual(events.map((event, index) => ({ seq: index + 1, event })));
    });

    it('logs a resumed conversation’s turn from its first event', async () => {
      const log = memoryTurnLog();
      const conversations = fakeConversations();
      conversations.own('conv_old', { botId: bot.id, owner: 'visitor:visitor-1' });
      const { events } = await logged({
        resume: log,
        conversations,
        conversationId: 'conv_old',
        owns: () => true,
      });
      expect(events[0]).toEqual({ type: 'user.ack', messageId: 'id_1' });
      const entries = await log.read(await keyOf('id_2', 'conv_old'), 0);
      expect(entries?.map(({ event }) => event)).toEqual(events);
    });

    it('keeps logging after the visitor left, to the end of the answer', async () => {
      const log = memoryTurnLog();
      const visitor = new AbortController();
      const gateway = fakeGateway(async (request) => {
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hi' });
        visitor.abort();
        await sleep(20);
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: ' there' });
        return COMPLETED;
      });
      let work: Promise<unknown> | undefined;
      const stream = streamTurn(
        options({
          gateway,
          resume: log,
          signal: visitor.signal,
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      );
      const reader = stream.getReader();
      await reader.read();
      await reader.cancel();
      await work;
      const entries = await log.read(await keyOf('id_2'), 0);
      expect(entries?.map(({ event }) => event.type)).toEqual([
        'conversation.created',
        'user.ack',
        'message.start',
        'text.delta',
        'text.delta',
        'message.end',
      ]);
    });

    it('logs the error that ends a turn out of time', async () => {
      const log = memoryTurnLog();
      const gateway = fakeGateway(
        (request) =>
          new Promise((_, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason));
          }),
      );
      const slowBot: Bot = { ...bot, limits: { ...bot.limits, turnTimeoutMs: 30 } };
      await logged({ resume: log, gateway, bot: slowBot });
      const entries = await log.read(await keyOf('id_2'), 0);
      expect(entries?.at(-1)?.event).toMatchObject({ type: 'error', code: 'timeout' });
    });

    it('goes on when the log fails, reporting the error by its name only', async () => {
      const failing: TurnEventLog = {
        shared: true,
        append: async () => {
          throw new Error('could not store "Hi there"');
        },
        read: async () => undefined,
        wait: async () => undefined,
      };
      const onError = vi.fn();
      const { events } = await logged({ resume: failing, onError });
      expect(events.at(-1)).toMatchObject({ type: 'message.end', reason: 'completed' });
      expect(onError).toHaveBeenCalledOnce();
      const [error] = onError.mock.calls[0] as [AskdareError];
      expect(error.code).toBe('internal_error');
      expect(error.message).toBe("The turn log failed, so this answer can't be resumed: Error.");
      expect(error.cause).toBe(undefined);
    });

    it('doesn’t log a turn refused before its conversation exists', async () => {
      const log = memoryTurnLog();
      const conversations = fakeConversations();
      const { events } = await logged({
        resume: log,
        conversations,
        conversationId: 'conv_foreign',
        owns: () => false,
      });
      expect(events).toEqual([expect.objectContaining({ type: 'error', code: 'not_found' })]);
      expect(log.turns).toBe(0);
    });
  });

  it('declares the streaming headers including the protocol version', () => {
    expect(STREAM_HEADERS).toMatchObject({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      'x-askdare-protocol': '1',
    });
  });
});

describe('streamTurn: tools read at runtime', () => {
  it('gives the gateway the tools loaded for the turn, and passes their reports to onError', async () => {
    const { defineTool } = await import('../tools/define-tool');
    const { z } = await import('zod');
    const listed = defineTool({
      name: 'crm__find',
      description: 'Placeholder.',
      input: z.looseObject({}),
      execute: () => 'ok',
      kind: 'mcp',
      load: async () => ({
        description: 'Listed.',
        parameters: { type: 'object' },
        strict: false,
        input: z.looseObject({}),
      }),
    });
    const down = defineTool({
      name: 'crm__down',
      description: 'Placeholder.',
      input: z.looseObject({}),
      execute: () => 'ok',
      kind: 'mcp',
      load: async (context) => {
        context.report(new Error('MCP server "crm" could not be listed.'));
        return undefined;
      },
    });
    const gateway = fakeGateway(async () => COMPLETED);
    const onError = vi.fn();
    await collect(
      streamTurn(options({ gateway, onError, bot: { ...bot, tools: [listed, down] } })),
    );
    const sent = gateway.requests[0]?.bot.tools ?? [];
    expect(sent.map((tool) => [tool.name, tool.description])).toEqual([['crm__find', 'Listed.']]);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'internal_error',
        message: 'MCP server "crm" could not be listed.',
      }),
    );
  });
});

describe('handoff.offer (ADR-0056)', () => {
  const answering = (reply = 'Hi!') =>
    fakeGateway(async (request) => {
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: reply });
      return { ...COMPLETED, replies: ['Thanks'] };
    });

  it('sends none without the option', async () => {
    const { events } = await collect(streamTurn(options({ gateway: answering() })));
    expect(events.some((event) => event.type === 'handoff.offer')).toBe(false);
  });

  it('comes once, after replies and right before message.end, with the check’s answer', async () => {
    for (const offered of [true, false]) {
      const { events } = await collect(
        streamTurn(options({ gateway: answering(), offered: Promise.resolve(offered) })),
      );
      const types = events.map((event) => event.type);
      expect(types.filter((type) => type === 'handoff.offer')).toHaveLength(1);
      expect(types.slice(-3)).toEqual(['replies', 'handoff.offer', 'message.end']);
      expect(events.at(-2)).toEqual({ type: 'handoff.offer', messageId: 'id_2', offered });
    }
  });

  it('waits for a late answer once the answer is complete, never before a text delta', async () => {
    let answer!: (value: boolean) => void;
    const offered = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    const seen: string[] = [];
    const read = collect(
      streamTurn(
        options({ gateway: answering(), offered, onEvent: (event) => seen.push(event.type) }),
      ),
    );
    await sleep(20);
    expect(seen).toContain('text.delta');
    expect(seen).not.toContain('message.end');
    answer(false);
    const { events } = await read;
    expect(events.slice(-2).map((event) => event.type)).toEqual(['handoff.offer', 'message.end']);
    expect(events.at(-2)).toMatchObject({ offered: false });
  });

  it('sends none for a turn that ends with an error', async () => {
    const gateway = fakeGateway(async () => {
      throw new AskdareError('upstream_error');
    });
    const { events } = await collect(
      streamTurn(options({ gateway, offered: Promise.resolve(true) })),
    );
    expect(events.at(-1)?.type).toBe('error');
    expect(events.some((event) => event.type === 'handoff.offer')).toBe(false);
  });

  it('goes into the turn log like every event', async () => {
    const resume = memoryTurnLog();
    let work: Promise<unknown> | undefined;
    const { events } = await collect(
      streamTurn(
        options({
          gateway: answering(),
          offered: Promise.resolve(false),
          resume,
          waitUntil: (promise) => {
            work = promise;
          },
        }),
      ),
    );
    await work;
    expect(events.some((event) => event.type === 'handoff.offer')).toBe(true);
    const key = await turnKey(async (value) => `hmac(${value})`, bot.id, 'conv_new', 'id_2');
    const entries = await resume.read(key, 0);
    expect(entries?.map(({ event }) => event)).toEqual(events);
  });
});

describe('a turn that moves to the fallback model (ADR-0047, decision 10)', () => {
  /** What a provider throws when it is down for a while. */
  class Outage extends Error {
    override readonly name = 'Outage';
  }
  const STEP_USAGE: TokenUsage = { ...COMPLETED.usage, inputTokens: 25_000 };
  type Said = string | Error | ((request: TurnRequest) => string | Error);
  interface SaidStep extends PortStep {
    readonly text: string;
  }

  /** A provider behind core's turn loop that says each of `script` in turn, or throws it. */
  function scriptedPort(request: TurnRequest, name: string, script: readonly Said[]): TurnPort {
    let calls = 0;
    const port: TurnPort<SaidStep> = {
      model: { provider: name, family: request.bot.model },
      replies: 'off',
      inlineFiles: true,
      accept: () => {},
      async step() {
        const next = script[calls] ?? script.at(-1) ?? '';
        calls += 1;
        const said = typeof next === 'function' ? next(request) : next;
        if (said instanceof Error) throw said;
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: said });
        return {
          reason: 'completed',
          model: `${request.bot.model}-2026`,
          usage: STEP_USAGE,
          usageKnown: true,
          costUsd: name === 'backup' ? 0.002 : undefined,
          lostAttempt: false,
          webSearchCalls: 0,
          functionCalls: [],
          answerItemId: 'msg_said',
          textItemId: 'msg_said',
          searchedFiles: false,
          citedFiles: false,
          text: said,
        };
      },
      stored: (step) => ({
        items: [
          {
            id: newItemId(),
            type: 'message',
            role: 'assistant',
            parts: [{ type: 'text', text: step.text }],
          },
        ],
        ids: new Map(),
      }),
      recover: async () => undefined,
      blocked: () => false,
      temporary: (error) => error instanceof Outage,
      failure: (error) =>
        error instanceof AskdareError
          ? error
          : new AskdareError('upstream_error', { cause: `${name} failed.` }),
    };
    return port;
  }

  /** A gateway that runs turns through core's loop on `scriptedPort`, with every request it got. */
  function portGateway(
    name: string,
    script: readonly Said[],
    extra: Partial<ModelGateway> = {},
  ): ModelGateway & { readonly requests: TurnRequest[] } {
    const requests: TurnRequest[] = [];
    const turnPort = (request: TurnRequest): TurnPort => {
      requests.push(request);
      return scriptedPort(request, name, script);
    };
    return {
      requests,
      uploadFile: async () => 'file-1',
      deleteFiles: async () => {},
      transcribe: async () => ({ text: '', seconds: 0 }),
      diagnose: async () => [],
      runTurn: (request) => runTurn(turnPort(request), request),
      turnPort,
      ...extra,
    };
  }

  const down = new Outage('The bot’s provider is down.');
  const settled = { reasoningEffort: 'low' } as const;
  const moving = createBot({
    id: 'support',
    model: { id: 'test-model', verbosity: 'low' },
    instructions: 'Be brief.',
    limits: { compactAt: 20_000 },
  });

  /** Runs one turn to the end of its `waitUntil` work. */
  async function run(overrides: Partial<StreamTurnOptions>) {
    let work: Promise<unknown> = Promise.resolve();
    const errors: AskdareError[] = [];
    const reports: ChatUsageReport[] = [];
    const records: TurnRecordInput[] = [];
    const { events } = await collect(
      streamTurn(
        options({
          bot: moving,
          conversations: memoryConversations(),
          onError: (error) => void errors.push(error),
          report: (report) => void reports.push(report),
          record: async (turn) => void records.push(turn),
          waitUntil: (promise) => {
            work = promise;
          },
          ...overrides,
        }),
      ),
    );
    await work;
    return { events, errors, report: reports[0], record: records[0] };
  }

  it('reports the model that answered, the bot’s own in fallbackFrom, and the fallback’s provider', async () => {
    const backup = portGateway('backup', ['Hello from the fallback.'], { provider: 'backup' });
    const gateway = portGateway('bot', [down]);
    const fallback = vi.fn(
      async (): Promise<FallbackTarget> => ({
        gateway: backup,
        model: 'backup-model',
        modelSettings: settled,
      }),
    );

    const { events, errors, report, record } = await run({ gateway, fallback });

    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events).toContainEqual({
      type: 'text.delta',
      messageId: 'id_2',
      delta: 'Hello from the fallback.',
    });
    expect(fallback).toHaveBeenCalledTimes(1);
    // The fallback's model and settings, none of the bot's, and no fallback of its own.
    const [moved] = backup.requests;
    expect(moved?.bot).toMatchObject({ id: 'support', model: 'backup-model' });
    expect(moved?.bot.modelSettings).toEqual(settled);
    expect(moved?.fallback).toBeUndefined();
    expect(report).toMatchObject({
      outcome: 'completed',
      model: 'backup-model-2026',
      fallbackFrom: { model: 'test-model', provider: 'openai' },
      provider: 'backup',
      steps: 1,
    });
    // The bot's call failed without a charge, and may have been billed.
    expect(report?.costUsd).toBeUndefined();
    expect(record?.charged).toEqual({ costUsd: 0.002, costPartial: true });
    // onError still hears of the bot's own failure.
    expect(errors.map((error) => error.code)).toEqual(['upstream_error']);
    expect(errors[0]?.cause).toBe('bot failed.');
  });

  it('names an adapter’s or a profile’s ID in fallbackFrom', async () => {
    const backup = portGateway('backup', ['Hello.']);
    const gateway = portGateway('bot', [down], { provider: 'acme' });
    const { report } = await run({
      gateway,
      fallback: async () => ({ gateway: backup, model: 'backup-model', modelSettings: {} }),
    });
    expect(report?.fallbackFrom).toEqual({ model: 'test-model', provider: 'acme' });
    // OpenAI answered: no provider field.
    expect(report && 'provider' in report).toBe(false);
  });

  it('reports the fallback’s model when its call fails too', async () => {
    const { report } = await run({
      gateway: portGateway('bot', [down]),
      fallback: async () => ({
        gateway: portGateway('backup', [new Error('Down as well.')]),
        model: 'backup-model',
        modelSettings: {},
      }),
    });
    expect(report).toMatchObject({
      model: 'backup-model',
      fallbackFrom: { model: 'test-model', provider: 'openai' },
    });
  });

  it('moves a playground turn too, reported as the console’s', async () => {
    const backup = portGateway('backup', ['Hello.']);
    const { report, events } = await run({
      source: 'console',
      gateway: portGateway('bot', [down]),
      fallback: async () => ({ gateway: backup, model: 'backup-model', modelSettings: {} }),
    });
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(report).toMatchObject({ source: 'console', model: 'backup-model-2026' });
    expect(report?.fallbackFrom).toEqual({ model: 'test-model', provider: 'openai' });
  });

  it('compacts no conversation after a move, which would go to the bot’s own model', async () => {
    const compact = vi.fn(async () => ({ outcome: 'compacted' as const, usage: COMPLETED.usage }));
    const backup = portGateway('backup', ['Hello.']);
    const fallback = async (): Promise<FallbackTarget> => ({
      gateway: backup,
      model: 'backup-model',
      modelSettings: {},
    });

    const kept = await run({ gateway: portGateway('bot', ['Hi.'], { compact }), fallback });
    expect(compact).toHaveBeenCalledTimes(1);
    expect(kept.report?.compaction?.outcome).toBe('compacted');

    const moved = await run({ gateway: portGateway('bot', [down], { compact }), fallback });
    expect(moved.report?.fallbackFrom).toBeDefined();
    expect(compact).toHaveBeenCalledTimes(1);
    expect(moved.report?.compaction).toBeUndefined();
  });

  it.each<[string, ProtocolEvent['type']]>([
    ['text', 'text.delta'],
    ['reasoning', 'reasoning'],
  ])('never moves once the turn sent %s', async (_, type) => {
    const fallback = vi.fn(async () => undefined);
    const gateway = portGateway('bot', [
      (request) => {
        request.emit(
          type === 'reasoning'
            ? { type: 'reasoning', messageId: request.messageId, state: 'started' }
            : { type: 'text.delta', messageId: request.messageId, delta: 'Hel' },
        );
        return down;
      },
    ]);
    const { events, errors, report } = await run({ gateway, fallback });
    expect(fallback).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'upstream_error' });
    expect(errors.map((error) => error.code)).toEqual(['upstream_error']);
    expect(report?.fallbackFrom).toBeUndefined();
  });

  it('never moves once output checks hold back what the turn sent', async () => {
    const fallback = vi.fn(async () => undefined);
    const gateway = portGateway('bot', [
      (request) => {
        request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hel' });
        return down;
      },
    ]);
    const checked = { ...moving, guardrails: { ...moving.guardrails, onOutput: () => undefined } };
    const { events } = await run({ bot: checked, gateway, fallback });
    expect(fallback).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'text.delta')).toBe(false);
  });

  it('ends with the bot’s own error when the fallback is none, as for a bot without one', async () => {
    const { events, errors, report } = await run({
      gateway: portGateway('bot', [down]),
      fallback: async () => undefined,
    });
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'upstream_error' });
    expect(errors.map((error) => error.code)).toEqual(['upstream_error']);
    expect(report?.fallbackFrom).toBeUndefined();
    expect(report?.model).toBe('test-model');
  });

  it('reports a fallback that can’t be had in askdare’s words, and ends with the bot’s error', async () => {
    const unavailable = new GatewayUnavailableError(
      '[askdare] The fallback resolver failed for bot "support".',
      { status: 'fail', title: 'The fallback resolver failed for this bot.' },
    );
    const marked = Object.assign(new Error('sk-proj-marked'), { name: 'LookupError' });
    for (const [thrown, expected] of [
      [unavailable, unavailable],
      [marked, 'The fallback model could not be had: LookupError.'],
    ] as const) {
      const { events, errors } = await run({
        gateway: portGateway('bot', [down]),
        fallback: async () => {
          throw thrown;
        },
      });
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'upstream_error' });
      const [reported, ended] = errors;
      if (typeof expected === 'string') {
        expect(reported?.code).toBe('internal_error');
        expect(reported?.message).toBe(expected);
        expect(JSON.stringify(errors.map((error) => [error.message, error.cause]))).not.toContain(
          'sk-proj',
        );
      } else {
        expect(reported).toBe(expected);
      }
      expect(ended?.code).toBe('upstream_error');
    }
  });

  it('reports a fallback port that can’t be made, and one that refuses the conversation', async () => {
    const broken = portGateway('backup', ['Hello.'], {
      turnPort: () => {
        throw new AskdareError('bot_unavailable', { cause: 'Backup has no such model.' });
      },
    });
    const refusing = portGateway('backup', ['Hello.'], {
      turnPort: (request) => ({
        ...scriptedPort(request, 'backup', ['Hello.']),
        accept: () => {
          throw new AskdareError('bot_unavailable', { cause: 'Backup can’t continue it.' });
        },
      }),
    });
    const made = await run({
      gateway: portGateway('bot', [down]),
      fallback: async () => ({ gateway: broken, model: 'backup-model', modelSettings: {} }),
    });
    expect(made.errors.map((error) => [error.code, error.message])).toEqual([
      ['internal_error', 'The fallback model could not be had: AskdareError.'],
      ['upstream_error', 'The assistant is temporarily unavailable. Please try again.'],
    ]);

    const refused = await run({
      gateway: portGateway('bot', [down]),
      fallback: async () => ({ gateway: refusing, model: 'backup-model', modelSettings: {} }),
    });
    expect(refused.events.at(-1)).toMatchObject({ type: 'error', code: 'upstream_error' });
    const [said] = refused.errors;
    expect(said?.code).toBe('bot_unavailable');
    expect(said?.cause).toBe(
      '[askdare] The fallback model of bot "support" can\'t continue this conversation.',
    );
    expect(refused.report?.fallbackFrom).toBeUndefined();
  });
});
