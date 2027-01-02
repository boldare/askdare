import { describe, expect, it } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore, AdminTurnRecord, AdminWriteOptions } from '../admin/port';
import { createBot } from '../bot/define-bot';
import { adminWriter } from './admin-records';
import type { TurnRecordInput } from './stream-turn';
import type { ChatCheckReport, ChatUsageReport } from './usage-report';

const usage = {
  inputTokens: 10,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 5,
  reasoningTokens: 0,
};

describe('adminWriter', () => {
  it('passes admin.retentionDays with every record it writes', async () => {
    const seen: [string, AdminWriteOptions | undefined][] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: (record, options) => {
        seen.push(['turn', options]);
        return memory.recordTurn(record, options);
      },
      recordTranscript: (record, options) => {
        seen.push(['transcript', options]);
        return memory.recordTranscript(record, options);
      },
      recordRating: (record, options) => {
        seen.push(['rating', options]);
        return memory.recordRating(record, options);
      },
    };
    const writer = adminWriter(store, { transcripts: true, retentionDays: 90, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Help.' });
    const at = Date.UTC(2026, 10, 27, 12);

    await writer.turn(bot, 'chat', {
      usage: {
        bot: 'support',
        version: 'default',
        model: 'test-model',
        conversation: 'pseudonym',
        visitor: 'visitor',
        startedAt: at,
        durationMs: 100,
        outcome: 'completed',
        usage,
        steps: 1,
        tools: [],
      },
      conversationId: 'conv_1',
      newConversation: true,
      citations: 0,
      check: undefined,
      transcript: {
        bot: 'support',
        version: 'default',
        visitor: 'visitor',
        conversationId: 'conv_1',
        itemId: 'itm_1',
        startedAt: at,
        model: 'gpt-test',
        input: 'Hi',
        attachments: 0,
        answer: 'Hello',
        ai: true,
        citations: [],
        reason: 'completed',
      },
    });
    await writer.rating({
      bot: 'support',
      conversationId: 'conv_1',
      visitor: 'visitor',
      at,
      source: 'chat',
      itemId: 'itm_1',
      rating: 'up',
    });

    expect(seen).toEqual([
      ['turn', { retentionDays: 90 }],
      ['transcript', { retentionDays: 90 }],
      ['rating', { retentionDays: 90 }],
    ]);
  });

  it('writes the web searches a turn ran, and none for a turn without', async () => {
    const written: AdminTurnRecord[] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: (record, options) => {
        written.push(record);
        return memory.recordTurn(record, options);
      },
    };
    const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Help.' });
    const at = Date.UTC(2026, 11, 4, 12);
    const turn = (conversationId: string, webSearchCalls: number | undefined) =>
      writer.turn(bot, 'chat', {
        usage: {
          bot: 'support',
          version: 'default',
          model: 'test-model',
          conversation: 'pseudonym',
          visitor: 'visitor',
          startedAt: at,
          durationMs: 100,
          outcome: 'completed',
          usage,
          steps: 2,
          tools: [],
          ...(webSearchCalls === undefined ? {} : { webSearchCalls }),
        },
        conversationId,
        newConversation: true,
        citations: 1,
        check: undefined,
        transcript: undefined,
      });

    await turn('conv_searched', 3);
    await turn('conv_none', 0);
    await turn('conv_unknown', undefined);

    expect(written.map((record) => [record.conversationId, record.webSearchCalls])).toEqual([
      ['conv_searched', 3],
      ['conv_none', undefined],
      ['conv_unknown', undefined],
    ]);
    expect(written.filter((record) => 'webSearchCalls' in record)).toHaveLength(1);
    const { turns } = await memory.days({ from: '2026-12-04', to: '2026-12-04' });
    expect(turns.map((row) => [row.turns, row.webSearchCalls])).toEqual([[3, 3]]);
  });

  it("copies each model's part, with a compaction's usage in the part of the model that answered", async () => {
    const written: AdminTurnRecord[] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: (record, options) => {
        written.push(record);
        return memory.recordTurn(record, options);
      },
    };
    const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Help.' });
    const at = Date.UTC(2026, 11, 26, 12);
    const used = (n: number) => ({
      inputTokens: 10 * n,
      cachedInputTokens: n,
      cacheWriteTokens: n,
      outputTokens: 2 * n,
      reasoningTokens: n,
    });
    const usageByModel = [
      { model: 'model-declined', usage: used(1) },
      { model: 'model-answered', usage: used(2) },
    ];
    const turn = (conversationId: string, extra: Partial<ChatUsageReport>) =>
      writer.turn(bot, 'chat', {
        usage: {
          bot: 'support',
          version: 'default',
          model: 'model-answered',
          conversation: 'pseudonym',
          visitor: 'visitor',
          startedAt: at,
          durationMs: 100,
          outcome: 'completed',
          usage: used(3),
          usageByModel,
          steps: 1,
          tools: [],
          ...extra,
        },
        conversationId,
        newConversation: true,
        citations: 1,
        check: undefined,
        transcript: undefined,
      });

    await turn('conv_split', {});
    await turn('conv_compacted', {
      compaction: { outcome: 'compacted', usage: used(5), durationMs: 50 },
    });
    // The compaction's model answered no part of the turn: it gets a part of its own.
    await turn('conv_other', {
      model: 'model-third',
      compaction: { outcome: 'compacted', usage: used(5), durationMs: 50 },
    });
    await turn('conv_plain', { usageByModel: undefined });

    expect(written.map((record) => [record.usage, record.usageByModel])).toEqual([
      [used(3), usageByModel],
      [
        used(8),
        [
          { model: 'model-declined', usage: used(1) },
          { model: 'model-answered', usage: used(7) },
        ],
      ],
      [used(8), [...usageByModel, { model: 'model-third', usage: used(5) }]],
      [used(3), undefined],
    ]);
    expect(written.filter((record) => 'usageByModel' in record)).toHaveLength(3);
    const { turns } = await memory.days({ from: '2026-12-26', to: '2026-12-26' });
    expect(turns.map((row) => [row.model, row.turns, row.usage])).toEqual([
      ['model-answered', 3, used(2 + 7 + 2 + 3)],
      ['model-declined', 0, used(3)],
      ['model-third', 1, used(5)],
    ]);
  });

  it("keeps the provider's charge, except for a turn whose compaction it leaves out", async () => {
    const written: AdminTurnRecord[] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: async (record) => void written.push(record),
    };
    const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Help.' });
    const turn = (charged: TurnRecordInput['charged'], fields: Partial<ChatUsageReport> = {}) =>
      writer.turn(bot, 'chat', {
        usage: {
          bot: 'support',
          version: 'default',
          model: 'test-model',
          conversation: 'pseudonym',
          visitor: 'visitor',
          startedAt: Date.UTC(2026, 11, 4, 12),
          durationMs: 100,
          outcome: 'completed',
          usage,
          steps: 1,
          tools: [],
          ...fields,
        },
        charged,
        conversationId: 'conv_1',
        newConversation: false,
        citations: 1,
        check: undefined,
        transcript: undefined,
      });

    await turn({ costUsd: 0 });
    await turn(undefined);
    await turn({ costUsd: 0.5 }, { compaction: { model: 'test-model', usage } as never });
    expect(written.map((record) => record.costUsd)).toEqual([0, undefined, undefined]);
    expect(written.filter((record) => 'costUsd' in record)).toHaveLength(1);
    // The known part of a turn that broke off, marked as a part.
    await turn({ costUsd: 0.25, costPartial: true }, { outcome: 'stopped' });
    expect(written.at(-1)).toMatchObject({ costUsd: 0.25, costPartial: true });
  });

  it('marks a turn that moved to a fallback model, on the row of that model, and no other', async () => {
    const written: AdminTurnRecord[] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: (record, options) => {
        written.push(record);
        return memory.recordTurn(record, options);
      },
    };
    const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'test-model', instructions: 'Help.' });
    const at = Date.UTC(2026, 11, 28, 12);
    const turn = (conversationId: string, fields: Partial<ChatUsageReport>) =>
      writer.turn(bot, 'chat', {
        usage: {
          bot: 'support',
          version: 'default',
          model: 'test-model',
          conversation: 'pseudonym',
          visitor: 'visitor',
          startedAt: at,
          durationMs: 100,
          outcome: 'completed',
          usage,
          steps: 1,
          tools: [],
          ...fields,
        },
        conversationId,
        newConversation: true,
        citations: 1,
        check: undefined,
        transcript: undefined,
      });
    const fallbackFrom = { model: 'test-model', provider: 'openai' };

    await turn('conv_moved', { model: 'backup-model', fallbackFrom });
    await turn('conv_failed', { model: 'backup-model', fallbackFrom, outcome: 'failed' });
    await turn('conv_stayed', {});

    expect(written.map((record) => [record.conversationId, record.model, record.fallback])).toEqual(
      [
        ['conv_moved', 'backup-model', true],
        ['conv_failed', 'backup-model', true],
        ['conv_stayed', 'test-model', undefined],
      ],
    );
    expect(written.filter((record) => 'fallback' in record)).toHaveLength(2);
    const { turns } = await memory.days({ from: '2026-12-28', to: '2026-12-28' });
    expect(turns.map((row) => [row.model, row.turns, row.failed, row.fallbackTurns])).toEqual([
      ['backup-model', 2, 1, 2],
      ['test-model', 1, 0, 0],
    ]);
  });
});

describe('adminWriter with checks (ADR-0052, decision 10)', () => {
  const used = (n: number) => ({
    inputTokens: 10 * n,
    cachedInputTokens: n,
    cacheWriteTokens: n,
    outputTokens: 2 * n,
    reasoningTokens: n,
  });
  const checked = (
    model: string | undefined,
    usage: ReturnType<typeof used> | undefined,
  ): ChatCheckReport => ({
    kind: 'commitments',
    outcome: 'passed',
    by: 'model',
    topics: [],
    ...(model === undefined ? {} : { model }),
    ...(usage === undefined ? {} : { usage }),
    durationMs: 900,
  });

  function recorder() {
    const written: AdminTurnRecord[] = [];
    const memory = memoryAdminStore();
    const store: AdminStore = {
      ...memory,
      recordTurn: (record, options) => {
        written.push(record);
        return memory.recordTurn(record, options);
      },
    };
    const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError: () => {} });
    const bot = createBot({ id: 'support', model: 'model-answered', instructions: 'Help.' });
    const turn = (
      conversationId: string,
      fields: Partial<ChatUsageReport>,
      charged?: TurnRecordInput['charged'],
    ) =>
      writer.turn(bot, 'chat', {
        usage: {
          bot: 'support',
          version: 'default',
          model: 'model-answered',
          conversation: 'pseudonym',
          visitor: 'visitor',
          startedAt: Date.UTC(2026, 11, 30, 12),
          durationMs: 100,
          outcome: 'completed',
          usage: used(3),
          steps: 1,
          tools: [],
          ...fields,
        },
        ...(charged ? { charged } : {}),
        conversationId,
        newConversation: true,
        citations: 1,
        check: undefined,
        transcript: undefined,
      });
    return { written, memory, turn };
  }

  it("adds every check's usage to the turn's and the compaction's", async () => {
    const { written, turn } = recorder();
    await turn('conv_checked', {
      compaction: { outcome: 'compacted', usage: used(5), durationMs: 50 },
      checks: [checked('model-answered', used(1)), checked(undefined, used(2))],
    });
    await turn('conv_unknown', { checks: [checked('model-answered', undefined)] });
    expect(written.map((record) => [record.usage, record.usageByModel])).toEqual([
      [used(11), undefined],
      [used(3), undefined],
    ]);
  });

  it("puts each check's usage in its model's part, and makes a split for another model", async () => {
    const { written, memory, turn } = recorder();
    // The check ran on another model than the turn: the split has two parts.
    await turn('conv_small', { checks: [checked('model-small', used(1))] });
    // A split from the turn: the check adds to the part of its model, or to a new one.
    await turn('conv_split', {
      usageByModel: [
        { model: 'model-declined', usage: used(1) },
        { model: 'model-answered', usage: used(2) },
      ],
      checks: [checked('model-declined', used(1)), checked('model-small', used(2))],
    });
    expect(written.map((record) => [record.usage, record.usageByModel])).toEqual([
      [
        used(4),
        [
          { model: 'model-answered', usage: used(3) },
          { model: 'model-small', usage: used(1) },
        ],
      ],
      [
        used(6),
        [
          { model: 'model-declined', usage: used(2) },
          { model: 'model-answered', usage: used(2) },
          { model: 'model-small', usage: used(2) },
        ],
      ],
    ]);
    const { turns } = await memory.days({ from: '2026-12-30', to: '2026-12-30' });
    expect(turns.map((row) => [row.model, row.turns, row.usage])).toEqual([
      ['model-answered', 2, used(5)],
      ['model-declined', 0, used(2)],
      ['model-small', 0, used(3)],
    ]);
  });

  it("puts a check that would make a ninth part in model's part", async () => {
    const { written, turn } = recorder();
    const others = Array.from({ length: 7 }, (_, index) => ({
      model: `model-${index}`,
      usage: used(0),
    }));
    const usageByModel = [...others, { model: 'model-answered', usage: used(3) }];
    await turn('conv_full', { usageByModel, checks: [checked('model-ninth', used(1))] });
    const split = written[0]?.usageByModel;
    expect(split).toHaveLength(8);
    expect(split?.find((part) => part.model === 'model-answered')?.usage).toEqual(used(4));
    expect(split?.some((part) => part.model === 'model-ninth')).toBe(false);
    expect(written[0]?.usage).toEqual(used(4));
  });

  it("keeps the turn's charge as a part once a check used tokens, and drops it with a compaction", async () => {
    const { written, turn } = recorder();
    await turn('conv_a', { checks: [checked('model-small', used(1))] }, { costUsd: 0.5 });
    await turn('conv_b', { checks: [checked('model-small', undefined)] }, { costUsd: 0.5 });
    await turn('conv_c', {}, { costUsd: 0.5 });
    await turn(
      'conv_d',
      {
        compaction: { outcome: 'compacted', usage: used(5), durationMs: 50 },
        checks: [checked('model-small', used(1))],
      },
      { costUsd: 0.5 },
    );
    await turn('conv_e', { checks: [checked('model-small', used(1))] });
    expect(written.map(({ costUsd, costPartial }) => [costUsd, costPartial])).toEqual([
      [0.5, true],
      [0.5, undefined],
      [0.5, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });
});
