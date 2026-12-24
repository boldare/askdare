import { describe, expect, it } from 'vitest';
import type { AdminStore, AdminTranscriptRecord } from '../admin/port';
import { transcriptModels } from './admin-models';

const DAY = Date.UTC(2026, 11, 1, 9);
const signal = new AbortController().signal;

const record = (fields: Partial<AdminTranscriptRecord> = {}): AdminTranscriptRecord => ({
  bot: 'support',
  conversationId: 'c1',
  visitor: 'v1',
  at: DAY,
  source: 'chat',
  input: 'Hi',
  attachments: 0,
  answer: 'Hello',
  citations: [],
  reason: 'completed',
  ...fields,
});

const store = (rows: readonly { day: string; version: string; model: string }[]) =>
  ({ days: async () => ({ turns: rows, ratings: [], events: [] }) }) as unknown as AdminStore;

describe('transcriptModels', () => {
  it('names the model when one answered for the version that day, and none when several did', async () => {
    const of = await transcriptModels(
      store([
        { day: '2026-12-01', version: 'default', model: 'model-a' },
        { day: '2026-12-01', version: 'brief', model: 'model-b' },
        { day: '2026-12-02', version: 'default', model: 'model-a' },
        { day: '2026-12-02', version: 'default', model: 'model-b' },
      ]),
      [record()],
      signal,
    );
    expect(of(record())).toBe('model-a');
    expect(of(record({ version: 'brief' }))).toBe('model-b');
    expect(of(record({ at: DAY + 86_400_000 }))).toBeUndefined();
    expect(of(record({ version: 'gone' }))).toBeUndefined();
  });

  it('names none, and fails nothing, when the store does or there is no record', async () => {
    const failing = {
      days: async () => {
        throw new Error('down');
      },
    } as unknown as AdminStore;
    expect((await transcriptModels(failing, [record()], signal))(record())).toBeUndefined();
    expect((await transcriptModels(failing, [], signal))(record())).toBeUndefined();
  });
});
